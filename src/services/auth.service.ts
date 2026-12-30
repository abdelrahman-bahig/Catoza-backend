import bcrypt from "bcryptjs";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { db, devices, googleAccounts, sessions, users } from "../db/index.js";
import { eq, and, gt, isNull } from "drizzle-orm";
import { durationEnv, requireEnv } from "../config.js";
import { ApiError } from "../errors.js";
import { isGooglePhoto, verifyGoogleToken } from "../lib/google.js";

const JWT_SECRET = requireEnv("JWT_SECRET");
const JWT_REFRESH_SECRET = requireEnv("JWT_REFRESH_SECRET");
if (JWT_SECRET === JWT_REFRESH_SECRET) {
  throw new Error("JWT_SECRET and JWT_REFRESH_SECRET must differ, or a refresh token works as an access token");
}
const ACCESS_SECONDS = durationEnv("JWT_EXPIRES_IN", 15 * 60);
const REFRESH_SECONDS = durationEnv("JWT_REFRESH_EXPIRES_IN", 30 * 86_400);

// Compared against when the email is unknown, so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 10);

const profileColumns = {
  id: users.id,
  email: users.email,
  displayName: users.displayName,
  avatarUrl: users.avatarUrl,
  instapayLink: users.instapayLink,
  instapayUsername: users.instapayUsername,
  vodafoneNumber: users.vodafoneNumber,
  createdAt: users.createdAt,
};

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export class AuthService {
  static async register(data: {
    email: string;
    password: string;
    displayName: string;
    avatarUrl?: string;
    instapayLink?: string;
    instapayUsername?: string;
    vodafoneNumber?: string;
    deviceName?: string;
  }) {
    const { password, deviceName, ...profile } = data;
    const [user] = await db
      .insert(users)
      .values({ ...profile, passwordHash: await bcrypt.hash(password, 10) })
      .onConflictDoNothing({ target: users.email })
      .returning(profileColumns);
    if (!user) throw ApiError.conflict("Email is already registered", "EMAIL_EXISTS");

    return { user, tokens: await this.generateTokens(user.id, user.email, deviceName) };
  }

  static async login(data: { email: string; password: string; deviceName?: string }) {
    const [row] = await db
      .select({ ...profileColumns, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.email, data.email))
      .limit(1);

    const match = await bcrypt.compare(data.password, row?.passwordHash ?? DUMMY_HASH);
    if (!row || !match) throw ApiError.unauthorized("Invalid email or password");

    const { passwordHash: _hash, ...user } = row;
    return { user, tokens: await this.generateTokens(user.id, user.email, data.deviceName) };
  }

  static async google(data: { idToken: string; deviceName?: string }) {
    const google = await verifyGoogleToken(data.idToken);

    const { created, user: found } = await db.transaction(async (tx) => {
      const linked = () =>
        tx
          .select(profileColumns)
          .from(googleAccounts)
          .innerJoin(users, eq(users.id, googleAccounts.userId))
          .where(eq(googleAccounts.sub, google.sub));
      const [known] = await linked();
      if (known) return { created: false, user: known };

      // Nobody knows this password, so the account can only be opened with Google.
      const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 10);
      const [added] = await tx
        .insert(users)
        .values({
          email: google.email,
          displayName: (google.name?.trim() || google.email.split("@")[0]).slice(0, 100),
          avatarUrl: google.picture,
          passwordHash,
        })
        .onConflictDoNothing({ target: users.email })
        .returning(profileColumns);
      if (added) {
        await tx.insert(googleAccounts).values({ sub: google.sub, userId: added.id });
        return { created: true, user: added };
      }

      const [existing] = await tx.select(profileColumns).from(users).where(eq(users.email, google.email)).for("update");
      const [link] = await tx
        .insert(googleAccounts)
        .values({ sub: google.sub, userId: existing.id })
        .onConflictDoNothing()
        .returning();
      if (!link) {
        const [mine] = await linked(); // two first sign-ins at the same moment
        if (mine) return { created: false, user: mine };
        throw ApiError.conflict("This email belongs to another Google account", "GOOGLE_ACCOUNT_MISMATCH");
      }

      // Registration never checked who owns the address, and Google just did. Whoever set the password
      // may be someone else, so it stops working and every other phone is signed out.
      await tx.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, existing.id));
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.userId, existing.id), isNull(sessions.revokedAt)));
      await tx.delete(devices).where(eq(devices.userId, existing.id));
      return { created: false, user: existing };
    });

    // Keeps up with the Google photo, but never replaces one the person chose in the app.
    let user = found;
    const current = found.avatarUrl;
    if (google.picture && google.picture !== current && (!current || isGooglePhoto(current))) {
      const [updated] = await db
        .update(users)
        .set({ avatarUrl: google.picture, updatedAt: new Date() })
        .where(and(eq(users.id, found.id), current ? eq(users.avatarUrl, current) : isNull(users.avatarUrl)))
        .returning(profileColumns);
      if (updated) user = updated;
    }

    return { created, user, tokens: await this.generateTokens(user.id, user.email, data.deviceName) };
  }

  static async refresh(refreshToken: string) {
    let payload: { id: string; email: string };
    try {
      payload = jwt.verify(refreshToken, JWT_REFRESH_SECRET, { algorithms: ["HS256"] }) as typeof payload;
    } catch {
      throw ApiError.unauthorized("Invalid or expired refresh token", "INVALID_REFRESH_TOKEN");
    }

    // Checking and revoking in one statement means a token can only ever be exchanged once.
    const [session] = await db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(sessions.userId, payload.id),
          eq(sessions.refreshTokenHash, hashToken(refreshToken)),
          gt(sessions.expiresAt, new Date()),
          isNull(sessions.revokedAt)
        )
      )
      .returning({ deviceName: sessions.deviceName });
    if (!session) throw ApiError.unauthorized("Refresh token revoked or expired", "REVOKED_SESSION");

    return this.generateTokens(payload.id, payload.email, session.deviceName ?? undefined);
  }

  static async logout(refreshToken: string) {
    const tokenHash = hashToken(refreshToken);
    await db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(eq(sessions.refreshTokenHash, tokenHash));
  }

  static async getMe(userId: string) {
    const [user] = await db
      .select(profileColumns)
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      throw ApiError.notFound("User not found");
    }

    return user;
  }

  static async updateProfile(
    userId: string,
    data: {
      displayName?: string;
      avatarUrl?: string;
      instapayLink?: string;
      instapayUsername?: string;
      vodafoneNumber?: string;
    }
  ) {
    const [updated] = await db
      .update(users)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(users.id, userId))
      .returning({ ...profileColumns, updatedAt: users.updatedAt });

    if (!updated) {
      throw ApiError.notFound("User not found");
    }

    return updated;
  }

  private static async generateTokens(userId: string, email: string, deviceName?: string) {
    const accessToken = jwt.sign({ id: userId, email }, JWT_SECRET, {
      expiresIn: ACCESS_SECONDS,
    });

    const refreshTokenRaw = crypto.randomBytes(32).toString("hex");
    const refreshToken = jwt.sign({ id: userId, email, raw: refreshTokenRaw }, JWT_REFRESH_SECRET, {
      expiresIn: REFRESH_SECONDS,
    });

    const expiresAt = new Date(Date.now() + REFRESH_SECONDS * 1000);

    await db.insert(sessions).values({
      userId,
      refreshTokenHash: hashToken(refreshToken),
      deviceName: deviceName || null,
      expiresAt,
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: ACCESS_SECONDS,
    };
  }
}
