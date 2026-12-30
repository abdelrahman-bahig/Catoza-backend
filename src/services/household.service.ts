import crypto from "crypto";
import { and, eq, getTableColumns, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, households, memberships, Tx, users } from "../db/index.js";
import { ApiError } from "../errors.js";
import { recordChange } from "../lib/access.js";
import { updateHousehold } from "../schemas.js";

const INVITE_DAYS = 14;
// No I, L, O or U, which are easy to misread. 8 characters give 40 bits.
const INVITE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function newInvite() {
  const code = Array.from({ length: 8 }, () => INVITE_ALPHABET[crypto.randomInt(32)]).join("");
  return { code, hash: hashInviteCode(code), expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000) };
}

function hashInviteCode(code: string): string {
  return crypto.createHash("sha256").update(code.trim().toUpperCase()).digest("hex");
}

/** Everything except the invite hash, which is short enough to reverse by brute force. */
export const { inviteCodeHash: _secret, ...householdColumns } = getTableColumns(households);

/** Locks the household so membership rules, such as keeping an admin, hold under concurrency. */
async function lockHousehold(tx: Tx, householdId: string) {
  await tx.select({ id: households.id }).from(households).where(eq(households.id, householdId)).for("update");
}

async function hasOtherMembers(tx: Tx, householdId: string, exceptMembershipId: string, onlyAdmins: boolean) {
  const [row] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.householdId, householdId),
        ne(memberships.id, exceptMembershipId),
        ne(memberships.status, "left"),
        onlyAdmins ? eq(memberships.role, "admin") : undefined
      )
    )
    .limit(1);
  return Boolean(row);
}

export class HouseholdService {
  static async createHousehold(
    userId: string,
    data: { name: string; currency?: string; timezone?: string }
  ) {
    const invite = newInvite();
    return db.transaction(async (tx) => {
      const [household] = await tx
        .insert(households)
        .values({
          name: data.name,
          currency: data.currency,
          timezone: data.timezone,
          inviteCodeHash: invite.hash,
          inviteCodeExpiresAt: invite.expiresAt,
          createdBy: userId,
        })
        .returning(householdColumns);
      const [membership] = await tx
        .insert(memberships)
        .values({ householdId: household.id, userId, role: "admin", status: "active" })
        .returning();
      await recordChange(tx, "household", { ...household, householdId: household.id });
      await recordChange(tx, "membership", membership);

      return { household, membership, inviteCode: invite.code }; // Only shown now and on regeneration
    });
  }

  /** What a code would let someone join, so the app can ask first. */
  static async previewInvite(userId: string, inviteCode: string) {
    const [household] = await db
      .select({ id: households.id, name: households.name, expiresAt: households.inviteCodeExpiresAt })
      .from(households)
      .where(eq(households.inviteCodeHash, hashInviteCode(inviteCode)))
      .limit(1);
    if (!household) throw ApiError.badRequest("Invalid invite code", "INVALID_INVITE_CODE");

    const [member] = await db
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(eq(memberships.householdId, household.id), eq(memberships.userId, userId), ne(memberships.status, "left"))
      );
    if (!member && household.expiresAt && household.expiresAt < new Date()) {
      throw ApiError.badRequest("Invite code has expired", "INVITE_CODE_EXPIRED");
    }
    return { householdId: household.id, name: household.name, alreadyMember: Boolean(member) };
  }

  static async joinByInviteCode(userId: string, inviteCode: string) {
    return db.transaction(async (tx) => {
      const [household] = await tx
        .select(householdColumns)
        .from(households)
        .where(eq(households.inviteCodeHash, hashInviteCode(inviteCode)))
        .limit(1)
        .for("update");

      if (!household) throw ApiError.badRequest("Invalid invite code", "INVALID_INVITE_CODE");
      if (household.inviteCodeExpiresAt && household.inviteCodeExpiresAt < new Date()) {
        throw ApiError.badRequest("Invite code has expired", "INVITE_CODE_EXPIRED");
      }

      const [existing] = await tx
        .select()
        .from(memberships)
        .where(and(eq(memberships.householdId, household.id), eq(memberships.userId, userId)));
      if (existing && existing.status !== "left") {
        throw ApiError.conflict("You are already a member of this household", "ALREADY_MEMBER");
      }

      // A returning member starts over as a regular member, unless nobody else is left to run it.
      const role = (await hasOtherMembers(tx, household.id, existing?.id ?? household.id, true))
        ? "member"
        : "admin";
      const [membership] = existing
        ? await tx
            .update(memberships)
            .set({
              status: "active",
              role,
              joinedAt: sql`now()`,
              updatedAt: new Date(),
              version: existing.version + 1,
            })
            .where(eq(memberships.id, existing.id))
            .returning()
        : await tx
            .insert(memberships)
            .values({ householdId: household.id, userId, role, status: "active" })
            .returning();
      await recordChange(tx, "membership", membership);
      return { household, membership };
    });
  }

  /** Changes details every member can see and edit, such as the Wi-Fi password. */
  static async updateHousehold(householdId: string, data: z.output<typeof updateHousehold>) {
    return db.transaction(async (tx) => {
      const [household] = await tx
        .update(households)
        .set({ ...data, version: sql`${households.version} + 1`, updatedAt: new Date() })
        .where(eq(households.id, householdId))
        .returning(householdColumns);
      await recordChange(tx, "household", { ...household, householdId });
      return household;
    });
  }

  static async generateNewInviteCode(householdId: string) {
    const invite = newInvite();
    await db
      .update(households)
      .set({ inviteCodeHash: invite.hash, inviteCodeExpiresAt: invite.expiresAt, updatedAt: new Date() })
      .where(eq(households.id, householdId));
    return { inviteCode: invite.code, expiresAt: invite.expiresAt };
  }

  static async listMembers(householdId: string) {
    return db
      .select({
        membershipId: memberships.id,
        role: memberships.role,
        status: memberships.status,
        joinedAt: memberships.joinedAt,
        userId: users.id,
        displayName: users.displayName,
        email: users.email,
        avatarUrl: users.avatarUrl,
        instapayLink: users.instapayLink,
        instapayUsername: users.instapayUsername,
        vodafoneNumber: users.vodafoneNumber,
      })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .where(eq(memberships.householdId, householdId));
  }

  /**
   * Members may change their own status and admins may remove others or change roles.
   * Someone who left can only come back with an invite code.
   */
  static async updateMembership(
    membershipId: string,
    actorId: string,
    data: { role?: "admin" | "member"; status?: "active" | "away" | "left" }
  ) {
    return db.transaction(async (tx) => {
      const [target] = await tx
        .select({ householdId: memberships.householdId })
        .from(memberships)
        .where(eq(memberships.id, membershipId));
      if (!target) throw ApiError.notFound("Membership not found");
      await lockHousehold(tx, target.householdId);

      const rows = await tx
        .select()
        .from(memberships)
        .where(eq(memberships.householdId, target.householdId));
      const actor = rows.find((m) => m.userId === actorId && m.status !== "left");
      const existing = rows.find((m) => m.id === membershipId);
      if (!actor || !existing) throw ApiError.notFound("Membership not found");

      const isSelf = existing.userId === actorId;
      if (actor.role !== "admin" && (data.role || !isSelf)) {
        throw ApiError.forbidden("Household admin privileges required", "ADMIN_REQUIRED");
      }
      if (existing.status === "left") {
        throw ApiError.conflict("This person left. They can rejoin with an invite code.", "MEMBER_LEFT");
      }

      const losesAdmin = existing.role === "admin" && (data.role === "member" || data.status === "left");
      if (
        losesAdmin &&
        !(await hasOtherMembers(tx, target.householdId, membershipId, true)) &&
        (data.status !== "left" || (await hasOtherMembers(tx, target.householdId, membershipId, false)))
      ) {
        throw ApiError.conflict("Make someone else an admin first", "LAST_ADMIN");
      }

      const [updated] = await tx
        .update(memberships)
        .set({ ...data, version: existing.version + 1, updatedAt: new Date() })
        .where(eq(memberships.id, membershipId))
        .returning();

      // A removed person may still know the invite code, so retire it.
      if (data.status === "left" && !isSelf) {
        await tx
          .update(households)
          .set({ inviteCodeHash: null, inviteCodeExpiresAt: null, updatedAt: new Date() })
          .where(eq(households.id, target.householdId));
      }
      await recordChange(tx, "membership", updated);
      return updated;
    });
  }

  static async getUserHouseholds(userId: string) {
    return db
      .select({ household: householdColumns, role: memberships.role, status: memberships.status })
      .from(memberships)
      .innerJoin(households, eq(memberships.householdId, households.id))
      .where(and(eq(memberships.userId, userId), ne(memberships.status, "left")));
  }
}
