import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  awayPeriods,
  choreAssignments,
  chores,
  db,
  Executor,
  households,
  inTx,
  memberships,
  noteReads,
  notes,
  pollOptions,
  polls,
  pollVotes,
  shoppingItems,
  Tx,
  users,
} from "../db/index.js";
import { CHORE_SCHEDULES, localDay, nextOccurrence, safeTimeZone } from "../domain/index.js";
import { ApiError } from "../errors.js";
import { assertMembers, assertVersion, recordChange, roleIn, visibleTo } from "../lib/access.js";
import { runOnce } from "../lib/idempotency.js";
import { errorFields, log } from "../lib/log.js";
import * as schemas from "../schemas.js";
import { Page } from "../schemas.js";
import { ExpenseService } from "./expense.service.js";
import { Notifications } from "./notification.service.js";

type InHousehold<T> = T & { householdId: string };

/** Notes the user may read: public ones, their own, and ones addressed to them. */
export const noteReadableBy = (userId: string) =>
  or(eq(notes.visibility, "all"), eq(notes.authorId, userId), eq(notes.recipientId, userId))!;

async function lockNote(tx: Tx, noteId: string, actorId: string) {
  const [row] = await tx
    .select({ note: notes, role: memberships.role })
    .from(notes)
    .innerJoin(memberships, visibleTo(actorId, notes.householdId))
    .where(and(eq(notes.id, noteId), isNull(notes.deletedAt), noteReadableBy(actorId)))
    .for("update", { of: notes });
  if (!row) throw ApiError.notFound("Note not found");
  return row;
}

async function lockShoppingItem(tx: Tx, itemId: string, actorId: string) {
  const [row] = await tx
    .select({ item: shoppingItems })
    .from(shoppingItems)
    .innerJoin(memberships, visibleTo(actorId, shoppingItems.householdId))
    .where(and(eq(shoppingItems.id, itemId), isNull(shoppingItems.deletedAt)))
    .for("update", { of: shoppingItems });
  if (!row) throw ApiError.notFound("Shopping item not found");
  return row.item;
}

async function lockPoll(tx: Tx, pollId: string, actorId: string) {
  const [row] = await tx
    .select({ poll: polls, role: memberships.role })
    .from(polls)
    .innerJoin(memberships, visibleTo(actorId, polls.householdId))
    .where(eq(polls.id, pollId))
    .for("update", { of: polls });
  if (!row) throw ApiError.notFound("Poll not found");
  if (row.poll.closesAt && row.poll.closesAt <= new Date()) {
    throw ApiError.conflict("This poll is closed", "POLL_CLOSED");
  }
  return row;
}

async function touchPoll(tx: Tx, poll: typeof polls.$inferSelect, closesAt = poll.closesAt) {
  const [updated] = await tx
    .update(polls)
    .set({ closesAt, version: poll.version + 1, updatedAt: new Date() })
    .where(eq(polls.id, poll.id))
    .returning();
  await recordChange(tx, "poll", updated);
  return updated;
}

/** Adds options and votes to polls with two queries, however many polls there are. */
export async function withOptions<T extends { id: string }>(ex: Executor, rows: T[]) {
  if (rows.length === 0) return [];
  const pollIds = rows.map((p) => p.id);
  const options = await ex
    .select()
    .from(pollOptions)
    .where(inArray(pollOptions.pollId, pollIds))
    .orderBy(asc(pollOptions.createdAt), asc(pollOptions.id));
  const votes = await ex
    .select({ pollOptionId: pollVotes.pollOptionId, userId: pollVotes.userId, voterName: users.displayName })
    .from(pollVotes)
    .innerJoin(pollOptions, eq(pollVotes.pollOptionId, pollOptions.id))
    .innerJoin(users, eq(pollVotes.userId, users.id))
    .where(inArray(pollOptions.pollId, pollIds));

  const votesByOption = Map.groupBy(votes, (v) => v.pollOptionId);
  const optionsByPoll = Map.groupBy(options, (o) => o.pollId);
  return rows.map((p) => ({
    ...p,
    options: (optionsByPoll.get(p.id) ?? []).map((o) => ({ ...o, votes: votesByOption.get(o.id) ?? [] })),
  }));
}

export class HouseholdLifeService {
  // === NOTES ===
  static async createNote(
    input: InHousehold<z.output<typeof schemas.createNote>> & { id?: string; authorId: string },
    outerTx?: Tx
  ) {
    return inTx(outerTx, async (tx) => {
      if (input.recipientId) await assertMembers(tx, input.householdId, [input.recipientId]);
      const [note] = await tx
        .insert(notes)
        .values({ ...input, visibility: input.recipientId ? "private" : input.visibility })
        .onConflictDoNothing()
        .returning();
      if (!note) {
        const [existing] = await tx
          .select()
          .from(notes)
          .where(
            and(
              eq(notes.id, input.id!),
              eq(notes.householdId, input.householdId),
              eq(notes.authorId, input.authorId)
            )
          );
        if (!existing) throw ApiError.conflict("This id is already in use", "ID_TAKEN");
        return existing;
      }
      await recordChange(tx, "note", note);
      return note;
    });
  }

  static async listNotes(householdId: string, currentUserId: string, page: Page) {
    return db
      .select({
        id: notes.id,
        title: notes.title,
        body: notes.body,
        pinned: notes.pinned,
        visibility: notes.visibility,
        createdAt: notes.createdAt,
        updatedAt: notes.updatedAt,
        version: notes.version,
        authorId: notes.authorId,
        authorName: users.displayName,
        recipientId: notes.recipientId,
      })
      .from(notes)
      .innerJoin(users, eq(notes.authorId, users.id))
      .where(and(eq(notes.householdId, householdId), isNull(notes.deletedAt), noteReadableBy(currentUserId)))
      .orderBy(desc(notes.pinned), desc(notes.createdAt), desc(notes.id))
      .limit(page.limit)
      .offset(page.offset);
  }

  static async updateNote(
    noteId: string,
    actorId: string,
    data: z.output<typeof schemas.updateNote>,
    outerTx?: Tx
  ) {
    return inTx(outerTx, async (tx) => {
      const { note } = await lockNote(tx, noteId, actorId);
      if (note.authorId !== actorId) {
        throw ApiError.forbidden("Only the author can edit a note", "NOT_AUTHOR");
      }
      const { baseVersion, ...changes } = data;
      assertVersion(note, baseVersion);
      const [updated] = await tx
        .update(notes)
        .set({ ...changes, version: note.version + 1, updatedAt: new Date() })
        .where(eq(notes.id, noteId))
        .returning();
      await recordChange(tx, "note", updated);
      return updated;
    });
  }

  static async markNoteAsRead(noteId: string, userId: string) {
    const [note] = await db
      .select({ id: notes.id })
      .from(notes)
      .innerJoin(memberships, visibleTo(userId, notes.householdId))
      .where(and(eq(notes.id, noteId), isNull(notes.deletedAt), noteReadableBy(userId)));
    if (!note) throw ApiError.notFound("Note not found");
    await db.insert(noteReads).values({ noteId, userId }).onConflictDoNothing();
    return { success: true };
  }

  static async deleteNote(noteId: string, actorId: string, outerTx?: Tx, baseVersion?: number) {
    return inTx(outerTx, async (tx) => {
      const { note, role } = await lockNote(tx, noteId, actorId);
      if (note.authorId !== actorId && role !== "admin") {
        throw ApiError.forbidden("Only the author or an admin can delete a note", "NOT_AUTHOR");
      }
      assertVersion(note, baseVersion);
      const [deleted] = await tx
        .update(notes)
        .set({ deletedAt: new Date(), version: note.version + 1, updatedAt: new Date() })
        .where(eq(notes.id, noteId))
        .returning();
      await recordChange(tx, "note", deleted, "delete");
      return deleted;
    });
  }

  // === CHORES ===
  static async createChore(input: InHousehold<z.output<typeof schemas.createChore>>) {
    return db.transaction(async (tx) => {
      await assertMembers(tx, input.householdId, input.rotationUserIds);
      const [chore] = await tx
        .insert(chores)
        .values({
          householdId: input.householdId,
          title: input.title,
          description: input.description,
          rotationJson: input.rotationUserIds,
          frequency: input.frequency,
        })
        .returning();
      const [assignment] = await tx
        .insert(choreAssignments)
        .values({
          choreId: chore.id,
          assigneeId: input.rotationUserIds[0],
          dueOn: input.firstDueOn
            ? new Date(input.firstDueOn)
            : nextOccurrence(CHORE_SCHEDULES[input.frequency], new Date()),
        })
        .returning();
      await recordChange(tx, "chore", chore);
      await recordChange(tx, "chore_assignment", { ...assignment, householdId: chore.householdId });
      return { chore, turn: { ...assignment, householdId: chore.householdId, choreTitle: chore.title } };
    });
  }

  static async listChores(householdId: string) {
    return db
      .select()
      .from(chores)
      .where(and(eq(chores.householdId, householdId), eq(chores.isActive, true)))
      .orderBy(asc(chores.createdAt));
  }

  /** Open assignments first, soonest due first, then history with the latest first. */
  static async listChoreAssignments(householdId: string, page: Page) {
    const isDone = sql`${choreAssignments.status} <> 'pending'`;
    return db
      .select({
        id: choreAssignments.id,
        choreId: chores.id,
        choreTitle: chores.title,
        assigneeId: users.id,
        assigneeName: users.displayName,
        dueOn: choreAssignments.dueOn,
        status: choreAssignments.status,
        completedAt: choreAssignments.completedAt,
        version: choreAssignments.version,
      })
      .from(choreAssignments)
      .innerJoin(chores, eq(choreAssignments.choreId, chores.id))
      .innerJoin(users, eq(choreAssignments.assigneeId, users.id))
      .where(eq(chores.householdId, householdId))
      .orderBy(
        isDone,
        sql`CASE WHEN ${isDone} THEN NULL ELSE ${choreAssignments.dueOn} END`,
        desc(choreAssignments.dueOn),
        choreAssignments.id
      )
      .limit(page.limit)
      .offset(page.offset);
  }

  /** Finishes an assignment and hands the chore to the next person in the rotation, exactly once. */
  static async updateChoreAssignment(
    assignmentId: string,
    status: "completed" | "skipped",
    actorId: string
  ) {
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select({ assignment: choreAssignments, chore: chores })
        .from(choreAssignments)
        .innerJoin(chores, eq(choreAssignments.choreId, chores.id))
        .innerJoin(memberships, visibleTo(actorId, chores.householdId))
        .where(eq(choreAssignments.id, assignmentId))
        .for("update", { of: choreAssignments });
      if (!row) throw ApiError.notFound("Chore assignment not found");

      const { assignment, chore } = row;
      if (assignment.status === status) return { assignment, next: null };
      if (assignment.status !== "pending") {
        throw ApiError.conflict(`This assignment is already ${assignment.status}`, "ASSIGNMENT_FINAL");
      }

      const now = new Date();
      const [updated] = await tx
        .update(choreAssignments)
        .set({
          status,
          completedAt: status === "completed" ? now : null,
          version: assignment.version + 1,
          updatedAt: now,
        })
        .where(eq(choreAssignments.id, assignmentId))
        .returning();
      await recordChange(tx, "chore_assignment", { ...updated, householdId: chore.householdId });

      const next = chore.isActive ? await this.assignNext(tx, chore, assignment, now) : null;
      return { assignment: updated, next };
    });
  }

  private static async assignNext(
    tx: Tx,
    chore: typeof chores.$inferSelect,
    previous: typeof choreAssignments.$inferSelect,
    now: Date
  ) {
    const rotation = (chore.rotationJson as string[] | null) ?? [];
    const present = new Set(
      (
        await tx
          .select({ userId: memberships.userId })
          .from(memberships)
          .where(and(eq(memberships.householdId, chore.householdId), ne(memberships.status, "left")))
      ).map((m) => m.userId)
    );
    // indexOf is -1 for someone no longer in the list, which starts the rotation over.
    const start = rotation.indexOf(previous.assigneeId) + 1;
    const assigneeId = rotation
      .map((_, i) => rotation[(start + i) % rotation.length])
      .find((userId) => present.has(userId));
    if (!assigneeId) return null;

    const schedule = CHORE_SCHEDULES[chore.frequency] ?? CHORE_SCHEDULES.weekly;
    let dueOn = nextOccurrence(schedule, previous.dueOn);
    while (dueOn <= now) dueOn = nextOccurrence(schedule, dueOn); // finished late: skip missed dates

    const [next] = await tx.insert(choreAssignments).values({ choreId: chore.id, assigneeId, dueOn }).returning();
    await recordChange(tx, "chore_assignment", { ...next, householdId: chore.householdId });
    return { ...next, householdId: chore.householdId, choreTitle: chore.title };
  }

  /** Tells people about the chores due today in their household's time zone. Running it again sends nothing. */
  static async remindDueChores(now = new Date()) {
    const DAY_MS = 86_400_000;
    const open = await db
      .select({
        id: choreAssignments.id,
        assigneeId: choreAssignments.assigneeId,
        dueOn: choreAssignments.dueOn,
        choreTitle: chores.title,
        householdId: chores.householdId,
        timezone: households.timezone,
      })
      .from(choreAssignments)
      .innerJoin(chores, and(eq(choreAssignments.choreId, chores.id), eq(chores.isActive, true)))
      .innerJoin(households, eq(chores.householdId, households.id))
      .innerJoin(memberships, visibleTo(choreAssignments.assigneeId, chores.householdId))
      .where(
        and(
          eq(choreAssignments.status, "pending"),
          gt(choreAssignments.dueOn, new Date(now.getTime() - DAY_MS)),
          lt(choreAssignments.dueOn, new Date(now.getTime() + DAY_MS))
        )
      );

    let sent = 0;
    for (const { timezone, ...turn } of open) {
      const zone = safeTimeZone(timezone);
      if (localDay(turn.dueOn, zone).getTime() !== localDay(now, zone).getTime()) continue;
      try {
        // The assignment's own id is the key, so overlapping or repeated sweeps remind once.
        const { replayed } = await runOnce(turn.assigneeId, turn.id, "chore-due", async () => ({}));
        if (replayed) continue;
        Notifications.choreDue(turn);
        sent++;
      } catch (err) {
        log("error", "chore reminder failed", { assignmentId: turn.id, ...errorFields(err) });
      }
    }
    return sent;
  }

  // === SHOPPING ITEMS ===
  static async addShoppingItem(
    input: InHousehold<z.output<typeof schemas.createShoppingItem>> & { id?: string; addedBy: string },
    outerTx?: Tx
  ) {
    return inTx(outerTx, async (tx) => {
      const [item] = await tx.insert(shoppingItems).values(input).onConflictDoNothing().returning();
      if (!item) {
        const [existing] = await tx
          .select()
          .from(shoppingItems)
          .where(
            and(
              eq(shoppingItems.id, input.id!),
              eq(shoppingItems.householdId, input.householdId),
              eq(shoppingItems.addedBy, input.addedBy)
            )
          );
        if (!existing) throw ApiError.conflict("This id is already in use", "ID_TAKEN");
        return existing;
      }
      await recordChange(tx, "shopping_item", item);
      return item;
    });
  }

  /** Items still to buy first, then the most recently bought. */
  static async listShoppingItems(householdId: string, page: Page) {
    return db
      .select({
        id: shoppingItems.id,
        name: shoppingItems.name,
        qty: shoppingItems.qty,
        addedBy: shoppingItems.addedBy,
        addedByName: users.displayName,
        boughtBy: shoppingItems.boughtBy,
        boughtAt: shoppingItems.boughtAt,
        version: shoppingItems.version,
        createdAt: shoppingItems.createdAt,
      })
      .from(shoppingItems)
      .innerJoin(users, eq(shoppingItems.addedBy, users.id))
      .where(and(eq(shoppingItems.householdId, householdId), isNull(shoppingItems.deletedAt)))
      .orderBy(sql`${shoppingItems.boughtAt} DESC NULLS FIRST`, desc(shoppingItems.createdAt), shoppingItems.id)
      .limit(page.limit)
      .offset(page.offset);
  }

  static async updateShoppingItem(
    itemId: string,
    actorId: string,
    data: z.output<typeof schemas.updateShoppingItem>,
    outerTx?: Tx
  ) {
    return inTx(outerTx, async (tx) => {
      const existing = await lockShoppingItem(tx, itemId, actorId);
      const { baseVersion, isBought, ...changes } = data;
      // Buying something always wins, even when made offline against an older version.
      if (!isBought) assertVersion(existing, baseVersion);

      const [updated] = await tx
        .update(shoppingItems)
        .set({
          ...changes,
          // Keep the first buyer if two people tick the same item.
          ...(isBought === true && !existing.boughtAt && { boughtBy: actorId, boughtAt: new Date() }),
          ...(isBought === false && { boughtBy: null, boughtAt: null }),
          version: existing.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(shoppingItems.id, itemId))
        .returning();
      await recordChange(tx, "shopping_item", updated);
      return updated;
    });
  }

  static async deleteShoppingItem(itemId: string, actorId: string, outerTx?: Tx) {
    return inTx(outerTx, async (tx) => {
      const existing = await lockShoppingItem(tx, itemId, actorId);
      const [deleted] = await tx
        .update(shoppingItems)
        .set({ deletedAt: new Date(), version: existing.version + 1, updatedAt: new Date() })
        .where(eq(shoppingItems.id, itemId))
        .returning();
      await recordChange(tx, "shopping_item", deleted, "delete");
      return deleted;
    });
  }

  /** Creates one expense for the items and takes them off the list, or does neither. */
  static async convertShoppingItemsToExpense(
    input: InHousehold<z.output<typeof schemas.convertShopping>> & { actorId: string },
    outerTx?: Tx
  ) {
    const itemIds = [...new Set(input.itemIds)];
    return inTx(outerTx, async (tx) => {
      const items = await tx
        .select()
        .from(shoppingItems)
        .where(
          and(
            inArray(shoppingItems.id, itemIds),
            eq(shoppingItems.householdId, input.householdId),
            isNull(shoppingItems.deletedAt)
          )
        )
        .orderBy(shoppingItems.id) // a fixed lock order prevents deadlocks
        .for("update");
      if (items.length !== itemIds.length) {
        throw ApiError.conflict("Some items are no longer on the list", "ITEMS_UNAVAILABLE");
      }

      const now = new Date();
      const archived = await tx
        .update(shoppingItems)
        .set({
          boughtBy: sql`coalesce(${shoppingItems.boughtBy}, ${input.payerId}::uuid)`,
          boughtAt: sql`coalesce(${shoppingItems.boughtAt}, now())`,
          deletedAt: now,
          updatedAt: now,
          version: sql`${shoppingItems.version} + 1`,
        })
        .where(inArray(shoppingItems.id, itemIds))
        .returning();
      for (const item of archived) await recordChange(tx, "shopping_item", item, "delete");

      return ExpenseService.createExpense(
        {
          householdId: input.householdId,
          payerId: input.payerId,
          createdBy: input.actorId,
          title: "Groceries (Shopping list items)",
          category: "groceries",
          amountMinor: input.amountMinor,
          splitMethod: "equal",
          participants: input.participantIds.map((userId) => ({
            userId,
            exactMinor: undefined,
            percentage: undefined,
            shares: undefined,
          })),
        },
        tx
      );
    });
  }

  // === POLLS ===
  static async createPoll(input: InHousehold<z.output<typeof schemas.createPoll>> & { createdBy: string }) {
    return db.transaction(async (tx) => {
      const [poll] = await tx
        .insert(polls)
        .values({
          householdId: input.householdId,
          question: input.question,
          createdBy: input.createdBy,
          closesAt: input.closesAt ? new Date(input.closesAt) : null,
        })
        .returning();
      // Distinct timestamps keep the options in the order they were given.
      const start = Date.now();
      await tx.insert(pollOptions).values(
        input.options.map((optionText, i) => ({
          pollId: poll.id,
          optionText,
          createdAt: new Date(start + i),
        }))
      );
      await recordChange(tx, "poll", poll);
      return (await withOptions(tx, [poll]))[0];
    });
  }

  static async listPolls(householdId: string, page: Page) {
    const rows = await db
      .select()
      .from(polls)
      .where(eq(polls.householdId, householdId))
      .orderBy(desc(polls.createdAt), desc(polls.id))
      .limit(page.limit)
      .offset(page.offset);
    return withOptions(db, rows);
  }

  /** Casts or moves the user's vote. The poll row is locked, so each person has one vote. */
  static async votePoll(pollId: string, pollOptionId: string, userId: string) {
    return db.transaction(async (tx) => {
      const { poll } = await lockPoll(tx, pollId, userId);
      const optionIds = (
        await tx.select({ id: pollOptions.id }).from(pollOptions).where(eq(pollOptions.pollId, pollId))
      ).map((o) => o.id);
      if (!optionIds.includes(pollOptionId)) {
        throw ApiError.badRequest("That option is not part of this poll", "INVALID_OPTION");
      }
      await tx
        .delete(pollVotes)
        .where(and(eq(pollVotes.userId, userId), inArray(pollVotes.pollOptionId, optionIds)));
      await tx.insert(pollVotes).values({ pollOptionId, userId });
      await touchPoll(tx, poll);
      return { success: true };
    });
  }

  static async closePoll(pollId: string, actorId: string) {
    return db.transaction(async (tx) => {
      const { poll, role } = await lockPoll(tx, pollId, actorId);
      if (poll.createdBy !== actorId && role !== "admin") {
        throw ApiError.forbidden("Only the creator or an admin can close a poll", "NOT_AUTHOR");
      }
      return (await withOptions(tx, [await touchPoll(tx, poll, new Date())]))[0];
    });
  }

  // === AWAY PERIODS ===
  static async addAwayPeriod(
    input: InHousehold<z.output<typeof schemas.createAwayPeriod>> & { userId: string }
  ) {
    const startsOn = new Date(input.startsOn);
    const endsOn = new Date(input.endsOn);
    if (endsOn <= startsOn) {
      throw ApiError.badRequest("End date must be after start date", "INVALID_DATES");
    }
    return db.transaction(async (tx) => {
      const [period] = await tx
        .insert(awayPeriods)
        .values({ householdId: input.householdId, userId: input.userId, startsOn, endsOn })
        .returning();
      await recordChange(tx, "away_period", period);
      return period;
    });
  }

  static async listAwayPeriods(householdId: string, page: Page) {
    return db
      .select({
        id: awayPeriods.id,
        userId: awayPeriods.userId,
        userName: users.displayName,
        startsOn: awayPeriods.startsOn,
        endsOn: awayPeriods.endsOn,
        createdAt: awayPeriods.createdAt,
      })
      .from(awayPeriods)
      .innerJoin(users, eq(awayPeriods.userId, users.id))
      .where(eq(awayPeriods.householdId, householdId))
      .orderBy(desc(awayPeriods.startsOn), awayPeriods.id)
      .limit(page.limit)
      .offset(page.offset);
  }
}
