import { z } from "zod";
import { isTimeZone } from "./domain/index.js";
import { storedReceiptUrl } from "./lib/receipt-links.js";

/** Request shapes shared by the REST routes and offline sync, so both enforce the same rules. */

const id = z.guid();
const dateTime = z.iso.datetime({ offset: true });

/** Whole minor units, sent as a number or a decimal string. */
const minorUnits = z
  .union([
    z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    z.string().regex(/^\d{1,15}$/, "Must be a whole number of minor units"),
  ])
  .transform((v) => BigInt(v));
const amountMinor = minorUnits.refine((v) => v > 0n, "Must be greater than zero");
const currency = z.string().length(3).nullish();

const url = z
  .string()
  .max(2000)
  .refine((v) => v.startsWith("/") || /^https?:\/\//i.test(v), "Must be a valid URL or path starting with '/'");
const receiptUrl = url.transform(storedReceiptUrl).nullish();

const splitMethod = z.enum(["equal", "exact", "percentage", "shares"]);
const participants = z
  .array(
    z.object({
      userId: id,
      exactMinor: minorUnits.nullish().transform((v) => v ?? undefined),
      percentage: z.number().nonnegative().max(100).nullish().transform((v) => v ?? undefined),
      shares: z.number().positive().max(1_000_000).nullish().transform((v) => v ?? undefined),
    })
  )
  .min(1)
  .max(100);

export const createExpense = z.object({
  payerId: id,
  title: z.string().min(1).max(200),
  notes: z.string().max(1000).nullish(),
  amountMinor,
  currency,
  category: z.string().min(1).max(50).default("general"),
  expenseDate: dateTime.optional(),
  splitMethod: splitMethod.default("equal"),
  participants,
  receiptUrl,
});

export const updateExpense = z.object({
  payerId: id.optional(),
  title: z.string().min(1).max(200).optional(),
  notes: z.string().max(1000).nullish(),
  amountMinor: amountMinor.optional(),
  category: z.string().min(1).max(50).optional(),
  expenseDate: dateTime.optional(),
  splitMethod: splitMethod.optional(),
  participants: participants.optional(),
  receiptUrl,
  baseVersion: z.number().int().positive(),
});

const paymentMethod = z.string().trim().min(1).max(30);
export const createSettlement = z.object({
  fromUser: id,
  toUser: id,
  amountMinor,
  currency,
  method: paymentMethod.nullish(),
});
export const updateSettlement = z.object({ method: paymentMethod });

export const createNote = z.object({
  title: z.string().max(100).nullish(),
  body: z.string().min(1).max(5000),
  recipientId: id.nullish(),
  pinned: z.boolean().optional(),
  visibility: z.enum(["all", "private"]).optional(),
});

export const updateNote = z.object({
  title: z.string().max(100).nullish(),
  body: z.string().min(1).max(5000).optional(),
  pinned: z.boolean().optional(),
  baseVersion: z.number().int().positive().optional(),
});

export const createShoppingItem = z.object({
  name: z.string().min(1).max(100),
  qty: z.string().max(20).optional(),
});

export const updateShoppingItem = z.object({
  name: z.string().min(1).max(100).optional(),
  qty: z.string().max(20).optional(),
  isBought: z.boolean().optional(),
  baseVersion: z.number().int().positive().optional(),
});

export const convertShopping = z.object({
  itemIds: z.array(id).min(1).max(200),
  payerId: id,
  amountMinor,
  participantIds: z.array(id).min(1).max(100),
});

export const createChore = z.object({
  title: z.string().min(1).max(100),
  description: z.string().max(500).nullish(),
  rotationUserIds: z.array(id).min(1).max(100),
  frequency: z.enum(["daily", "weekly", "biweekly", "monthly"]).default("weekly"),
  firstDueOn: dateTime.optional(),
});

export const updateAssignment = z.object({
  status: z.enum(["completed", "skipped"]).default("completed"),
});

export const createPoll = z.object({
  question: z.string().min(1).max(300),
  options: z.array(z.string().min(1).max(100)).min(2).max(20),
  closesAt: dateTime.nullish(),
});

export const vote = z.object({ pollOptionId: id });

export const createAwayPeriod = z.object({ startsOn: dateTime, endsOn: dateTime });

const startsOn = z.union([z.iso.date(), dateTime]);

export const createRecurring = z.object({
  title: z.string().min(1).max(200),
  amountMinor,
  currency,
  payerId: id,
  category: z.string().min(1).max(50).default("recurring"),
  splitMethod: splitMethod.default("equal"),
  participants,
  rrule: z.string().min(1).max(200),
  startsOn: startsOn.optional(),
});

export const updateRecurring = createRecurring
  .omit({ currency: true, category: true, splitMethod: true })
  .partial()
  .extend({
    category: z.string().min(1).max(50).optional(),
    splitMethod: splitMethod.optional(),
    active: z.boolean().optional(),
    baseVersion: z.number().int().positive().optional(),
  });

export const createHousehold = z.object({
  name: z.string().min(1).max(100),
  currency: z.string().regex(/^[A-Za-z]{3}$/).transform((c) => c.toUpperCase()).optional(),
  timezone: z.string().refine(isTimeZone, "Unknown time zone").optional(),
});

/** An empty value clears a detail. */
const flatDetail = z
  .string()
  .trim()
  .max(500)
  .transform((v) => v || null)
  .nullable()
  .optional();

export const updateHousehold = z
  .object({
    address: flatDetail,
    wifiName: flatDetail,
    wifiPassword: flatDetail,
    doormanName: flatDetail,
    doormanPhone: flatDetail,
  })
  .refine((v) => Object.values(v).some((d) => d !== undefined), "Provide at least one detail");

export const updateMembership = z
  .object({
    role: z.enum(["admin", "member"]).optional(),
    status: z.enum(["active", "away", "left"]).optional(),
  })
  .refine((v) => v.role || v.status, "Provide a role or a status");

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const instapayLink = z.string().max(255);
const instapayUsername = z.string().max(100);
const vodafoneNumber = z.string().trim().max(20);

export const register = z.object({
  email,
  password: z.string().min(8).max(200),
  displayName: z.string().trim().min(1).max(100),
  avatarUrl: url.optional(),
  instapayLink: instapayLink.optional(),
  instapayUsername: instapayUsername.optional(),
  vodafoneNumber: vodafoneNumber.optional(),
  deviceName: z.string().max(100).optional(),
});

export const updateProfile = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  avatarUrl: url.optional(),
  instapayLink: instapayLink.optional(),
  instapayUsername: instapayUsername.optional(),
  vodafoneNumber: vodafoneNumber.optional(),
});

export const login = z.object({
  email,
  password: z.string().max(200),
  deviceName: z.string().max(100).optional(),
});

export const google = z.object({
  idToken: z.string().min(20).max(8_000),
  deviceName: z.string().max(100).optional(),
});

/** List paging. Values above the maximum are capped rather than rejected. */
export const page = z.object({
  limit: z.coerce.number().int().positive().default(100).transform((n) => Math.min(n, 200)),
  offset: z.coerce.number().int().nonnegative().max(1_000_000).default(0),
});

export const listExpenses = page.extend({
  limit: z.coerce.number().int().positive().default(50).transform((n) => Math.min(n, 200)),
  category: z.string().optional(),
  status: z.enum(["active", "cancelled", "disputed"]).optional(),
  from: startsOn.optional(),
  to: startsOn.optional(),
});

export type CreateExpense = z.output<typeof createExpense>;
export type UpdateExpense = z.output<typeof updateExpense>;
export type ListExpenses = z.output<typeof listExpenses>;
export type Page = z.output<typeof page>;
