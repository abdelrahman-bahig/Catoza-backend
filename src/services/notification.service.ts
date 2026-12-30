import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { waitUntil } from "@vercel/functions";
import jwt from "jsonwebtoken";
import {
  db,
  devices,
  expenseComments,
  expenses,
  expenseShares,
  households,
  memberships,
  settlements,
  users,
} from "../db/index.js";
import { formatMoney, safeTimeZone } from "../domain/index.js";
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

type Expense = Pick<
  typeof expenses.$inferSelect,
  "id" | "householdId" | "title" | "payerId" | "createdBy" | "amountMinor" | "currency"
>;
type Settlement = typeof settlements.$inferSelect;

export interface ChoreTurn {
  id: string;
  householdId: string;
  assigneeId: string;
  choreTitle: string;
  dueOn: Date;
}
const choreData = (turn: ChoreTurn) => ({ type: "chore_assignment", id: turn.id, householdId: turn.householdId });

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

async function sendToDevice(account: ServiceAccount, bearer: string, token: string, message: Message) {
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
    targets.map(({ token }) =>
      // One phone failing must not stop the wait for the others.
      sendToDevice(account, bearer, token, message).catch((err) =>
        log("warn", "push notification failed", errorFields(err))
      )
    )
  );
}

type Outgoing = { to: (string | null)[] } & Message;

/**
 * Runs after the response, so looking up names and a slow or failing push never affect the request.
 * `actorId` is whoever did it, and is never told about it. It is null when the server did it.
 */
function notify(actorId: string | null, build: () => Promise<Outgoing[]>) {
  if (!process.env.FCM_SERVICE_ACCOUNT_JSON) return;
  const send = async () => {
    const messages = await build();
    await Promise.all(
      messages.map(({ to, ...message }) => {
        const recipients = [...new Set(to)].filter((id): id is string => id !== null && id !== actorId);
        return sendToUsers(recipients, message);
      })
    );
  };
  waitUntil(send().catch((err) => log("error", "push notification failed", errorFields(err))));
}

async function namesOf(...userIds: string[]): Promise<string[]> {
  const rows = await db
    .select({ id: users.id, name: users.displayName })
    .from(users)
    .where(inArray(users.id, userIds));
  const names = new Map(rows.map((r) => [r.id, r.name]));
  return userIds.map((id) => names.get(id) ?? "Someone");
}

/** Everyone an expense concerns who still lives there, since only they can open it. */
async function concernedBy(expense: Expense, alsoIds: string[] = []): Promise<string[]> {
  const shares = await db
    .select({ userId: expenseShares.userId })
    .from(expenseShares)
    .where(eq(expenseShares.expenseId, expense.id));
  const ids = [expense.payerId, expense.createdBy, ...shares.map((s) => s.userId), ...alsoIds];
  const present = await db
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.householdId, expense.householdId),
        inArray(memberships.userId, ids),
        ne(memberships.status, "left")
      )
    );
  return present.map((m) => m.userId);
}

const about = (expense: Expense) => ({ type: "expense", id: expense.id, householdId: expense.householdId });
const amountOf = (item: { amountMinor: bigint; currency: string }) => formatMoney(item.amountMinor, item.currency);

/** Tells everyone an expense concerns that somebody did something to it. */
function expenseNews(
  expense: Expense,
  actorId: string,
  title: string,
  body: (actor: string) => string,
  alsoIds?: string[]
) {
  notify(actorId, async () => {
    const [to, [actor]] = await Promise.all([concernedBy(expense, alsoIds), namesOf(actorId)]);
    return [{ to, title, body: body(actor), data: about(expense) }];
  });
}

/** Call these only after the change has been committed, and only when something really changed. */
export const Notifications = {
  expenseCreated(expense: Expense, actorId: string) {
    expenseNews(expense, actorId, "New expense", (actor) => `${actor} added ${expense.title}, ${amountOf(expense)}`);
  },
  /** `previousIds` are the people it concerned before, who may no longer be part of it. */
  expenseChanged(expense: Expense, actorId: string, previousIds: string[]) {
    expenseNews(
      expense,
      actorId,
      "Expense changed",
      (actor) => `${actor} changed ${expense.title}, now ${amountOf(expense)}`,
      previousIds
    );
  },
  expenseCancelled(expense: Expense, actorId: string) {
    expenseNews(
      expense,
      actorId,
      "Expense cancelled",
      (actor) => `${actor} cancelled ${expense.title}, ${amountOf(expense)}`
    );
  },
  expenseDisputed(expense: Expense, actorId: string) {
    notify(actorId, async () => {
      const [actor] = await namesOf(actorId);
      return [
        {
          to: [expense.payerId, expense.createdBy],
          title: "Expense disputed",
          body: `${actor} disputed ${expense.title}, ${amountOf(expense)}`,
          data: about(expense),
        },
      ];
    });
  },
  /** `disputedBy` may not be part of the expense, but is waiting for this. */
  disputeResolved(expense: Expense, actorId: string, disputedBy: string | undefined) {
    expenseNews(
      expense,
      actorId,
      "Dispute resolved",
      (actor) => `${actor} resolved the dispute about ${expense.title}, ${amountOf(expense)}`,
      disputedBy ? [disputedBy] : []
    );
  },
  /** The comment itself stays out of the notification, which can show on a locked phone. */
  commentAdded(expense: Expense, actorId: string) {
    notify(actorId, async () => {
      const comments = await db
        .selectDistinct({ authorId: expenseComments.authorId })
        .from(expenseComments)
        .where(and(eq(expenseComments.expenseId, expense.id), isNull(expenseComments.deletedAt)));
      const [to, [actor]] = await Promise.all([
        concernedBy(expense, comments.map((c) => c.authorId)),
        namesOf(actorId),
      ]);
      return [{ to, title: "New comment", body: `${actor} commented on ${expense.title}`, data: about(expense) }];
    });
  },
  /** One message per bill, however many missed runs were caught up. Nobody entered it, so its payer is told too. */
  recurringAdded(added: Expense[]) {
    const latest = added.at(-1);
    if (!latest) return;
    notify(null, async () => [
      {
        to: await concernedBy(latest),
        title: "Recurring bill added",
        body: `${latest.title}, ${added.length > 1 ? `${added.length} × ` : ""}${amountOf(latest)}`,
        data: about(latest),
      },
    ]);
  },
  settlement(settlement: Settlement, actorId: string) {
    notify(actorId, async () => {
      const { fromUser, toUser, status } = settlement;
      const [actor, payer, recipient] = await namesOf(actorId, fromUser, toUser);
      const amount = amountOf(settlement);
      const data = { type: "settlement", id: settlement.id, householdId: settlement.householdId };
      if (status === "pending") {
        // Only the recipient can confirm it, so the payer is just told that it was recorded.
        const paid = actorId === toUser ? "you paid them" : `you paid ${recipient}`;
        return [
          { to: [toUser], title: "Payment to confirm", body: `${payer} paid you ${amount}`, data },
          { to: [fromUser], title: "Payment recorded", body: `${actor} recorded that ${paid} ${amount}`, data },
        ];
      }
      const [title, body] =
        status === "confirmed"
          ? ["Payment confirmed", `${actor} confirmed your payment of ${amount}`]
          : actorId === fromUser
            ? ["Payment withdrawn", `${actor} withdrew the payment of ${amount}`]
            : ["Payment rejected", `${actor} rejected your payment of ${amount}`];
      return [{ to: [fromUser, toUser], title, body, data }];
    });
  },
  /** Private, so it says who wrote it and nothing else. */
  noteReceived(note: { id: string; householdId: string; recipientId: string | null }, actorId: string) {
    if (!note.recipientId) return;
    notify(actorId, async () => {
      const [actor] = await namesOf(actorId);
      return [
        {
          to: [note.recipientId],
          title: "New note for you",
          body: `${actor} left you a note`,
          data: { type: "note", id: note.id, householdId: note.householdId },
        },
      ];
    });
  },
  choreAssigned(turn: ChoreTurn, actorId: string) {
    notify(actorId, async () => {
      const [household] = await db
        .select({ timezone: households.timezone })
        .from(households)
        .where(eq(households.id, turn.householdId));
      const due = new Intl.DateTimeFormat("en-GB", {
        timeZone: safeTimeZone(household?.timezone),
        weekday: "short",
        day: "numeric",
        month: "short",
      }).format(turn.dueOn);
      const body = `${turn.choreTitle}, due ${due}`;
      return [{ to: [turn.assigneeId], title: "Your next chore", body, data: choreData(turn) }];
    });
  },
  choreDue(turn: ChoreTurn) {
    notify(null, async () => [
      { to: [turn.assigneeId], title: "Your chore is due today", body: turn.choreTitle, data: choreData(turn) },
    ]);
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
