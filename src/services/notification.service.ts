import { and, eq, inArray } from "drizzle-orm";
import { waitUntil } from "@vercel/functions";
import jwt from "jsonwebtoken";
import { db, devices, expenses, settlements } from "../db/index.js";
import { errorFields, log } from "../lib/log.js";

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

interface Message {
  title: string;
  body: string;
  /** Lets the app open the right screen. FCM only accepts string values. */
  data: Record<string, string>;
}

type Expense = Pick<typeof expenses.$inferSelect, "id" | "householdId" | "title" | "payerId" | "createdBy">;
type Settlement = typeof settlements.$inferSelect;

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
let accessToken: { value: string; expiresAt: number } | null = null;

function serviceAccount(): ServiceAccount | null {
  const raw = process.env.FCM_SERVICE_ACCOUNT_JSON?.trim();
  return raw ? (JSON.parse(raw) as ServiceAccount) : null;
}

async function getAccessToken(account: ServiceAccount): Promise<string> {
  if (accessToken && accessToken.expiresAt > Date.now() + 60_000) return accessToken.value;
  const assertion = jwt.sign({ scope: SCOPE }, account.private_key, {
    algorithm: "RS256",
    issuer: account.client_email,
    audience: TOKEN_URL,
    expiresIn: 3600,
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`FCM sign-in failed with status ${res.status}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  accessToken = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return accessToken.value;
}

/** For health checks: false when push isn't set up, and throws when Google refuses the credentials. */
export async function checkPush(): Promise<boolean> {
  const account = serviceAccount();
  if (!account) return false;
  await getAccessToken(account);
  return true;
}

/** Sends to every device of the given users and forgets devices FCM says are gone. */
export async function sendToUsers(userIds: string[], message: Message) {
  const account = serviceAccount();
  if (!account || userIds.length === 0) return;

  const targets = await db
    .selectDistinct({ token: devices.fcmToken })
    .from(devices)
    .where(inArray(devices.userId, userIds));
  if (targets.length === 0) return;

  const bearer = await getAccessToken(account);
  await Promise.all(
    targets.map(async ({ token }) => {
      const res = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: message.title, body: message.body },
            data: message.data,
          },
        }),
        signal: AbortSignal.timeout(5_000),
      });
      if (res.status === 404) await db.delete(devices).where(eq(devices.fcmToken, token));
      else if (!res.ok) log("warn", "push notification failed", { status: res.status });
    })
  );
}

/** Runs after the response, so a slow or failing push never affects the request. */
function notify(userIds: (string | null)[], actorId: string, message: Message) {
  if (!process.env.FCM_SERVICE_ACCOUNT_JSON) return;
  const recipients = [...new Set(userIds)].filter((id): id is string => id !== null && id !== actorId);
  waitUntil(
    sendToUsers(recipients, message).catch((err) =>
      log("error", "push notification failed", errorFields(err))
    )
  );
}

/** Call these only after the change has been committed. */
export const Notifications = {
  expenseCreated(expense: Expense & { shares: { userId: string }[] }, actorId: string) {
    notify([expense.payerId, ...expense.shares.map((s) => s.userId)], actorId, {
      title: "New expense",
      body: expense.title,
      data: { type: "expense", id: expense.id, householdId: expense.householdId },
    });
  },
  expenseDisputed(expense: Expense, actorId: string) {
    notify([expense.payerId, expense.createdBy], actorId, {
      title: "Expense disputed",
      body: expense.title,
      data: { type: "expense", id: expense.id, householdId: expense.householdId },
    });
  },
  settlement(settlement: Settlement, actorId: string) {
    const title = {
      pending: "Payment to confirm",
      confirmed: "Payment confirmed",
      rejected: "Payment rejected",
    }[settlement.status as "pending" | "confirmed" | "rejected"];
    notify([settlement.fromUser, settlement.toUser], actorId, {
      title,
      body: "Open the app to see the details",
      data: { type: "settlement", id: settlement.id, householdId: settlement.householdId },
    });
  },
  noteReceived(note: { id: string; householdId: string; recipientId: string | null }, actorId: string) {
    notify([note.recipientId], actorId, {
      title: "New note for you",
      body: "Open the app to read it",
      data: { type: "note", id: note.id, householdId: note.householdId },
    });
  },
  choreAssigned(assignment: { id: string; assigneeId: string; choreTitle: string }, actorId: string) {
    notify([assignment.assigneeId], actorId, {
      title: "Your turn",
      body: assignment.choreTitle,
      data: { type: "chore_assignment", id: assignment.id },
    });
  },
};

export class DeviceService {
  /** A phone belongs to whoever signed in last, so its previous user stops getting notifications there. */
  static async register(userId: string, fcmToken: string, platform: string) {
    return db.transaction(async (tx) => {
      const owned = await tx.select().from(devices).where(eq(devices.fcmToken, fcmToken));
      const existing = owned.find((d) => d.userId === userId);
      const others = owned.filter((d) => d.id !== existing?.id).map((d) => d.id);
      if (others.length) await tx.delete(devices).where(inArray(devices.id, others));
      if (existing) {
        await tx.update(devices).set({ lastSeenAt: new Date(), platform }).where(eq(devices.id, existing.id));
        return { id: existing.id, created: false };
      }
      const [device] = await tx.insert(devices).values({ userId, fcmToken, platform }).returning();
      return { id: device.id, created: true };
    });
  }

  static async unregister(userId: string, fcmToken: string) {
    await db.delete(devices).where(and(eq(devices.userId, userId), eq(devices.fcmToken, fcmToken)));
  }
}
