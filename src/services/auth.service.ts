import bcrypt from "bcryptjs";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { db, users, sessions } from "../db/index.js";
import { eq, and, gt, isNull } from "drizzle-orm";
import { durationEnv, requireEnv } from "../config.js";
import { ApiError } from "../errors.js";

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
