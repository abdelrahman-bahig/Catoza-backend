import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  bigint,
  boolean,
  jsonb,
  bigserial,
  doublePrecision,
  primaryKey,
  uniqueIndex,
  index,
  customType,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const xid8 = customType<{ data: string }>({ dataType: () => "xid8" });

// 1. Users
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash").notNull(),
  avatarUrl: text("avatar_url"),
  instapayLink: text("instapay_link"),
  instapayUsername: text("instapay_username"),
  vodafoneNumber: text("vodafone_number"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// 2. Sessions (refresh tokens)
export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  refreshTokenHash: text("refresh_token_hash").notNull(),
  deviceName: text("device_name"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("sessions_token_hash_idx").on(table.refreshTokenHash),
  index("sessions_user_idx").on(table.userId),
  index("sessions_expires_idx").on(table.expiresAt),
]);

// Google accounts linked to users. Separate from users, so sign-in with a password never depends on it.
export const googleAccounts = pgTable("google_accounts", {
  sub: text("sub").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// 3. Devices (FCM push registration)
export const devices = pgTable("devices", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  fcmToken: text("fcm_token").notNull(),
  platform: text("platform").notNull().default("android"),
  language: text("language").notNull().default("en"), // of the notifications: 'en' | 'ar'
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("devices_user_idx").on(table.userId),
  index("devices_token_idx").on(table.fcmToken),
]);

// 4. Households
export const households = pgTable("households", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  currency: text("currency").notNull().default("EGP"),
  timezone: text("timezone").notNull().default("Africa/Cairo"),
  // Shared with everyone in the flat.
  address: text("address"),
  wifiName: text("wifi_name"),
  wifiPassword: text("wifi_password"),
  doormanName: text("doorman_name"),
  doormanPhone: text("doorman_phone"),
  inviteCodeHash: text("invite_code_hash"),
  inviteCodeExpiresAt: timestamp("invite_code_expires_at", { withTimezone: true }),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("households_invite_code_idx").on(table.inviteCodeHash),
]);

// 5. Memberships
export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"), // 'admin' | 'member'
    status: text("status").notNull().default("active"), // 'active' | 'away' | 'left'
    version: integer("version").notNull().default(1),
    joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("household_user_unique_idx").on(table.householdId, table.userId),
    index("membership_user_id_idx").on(table.userId),
  ]
);

// 6. Away Periods
export const awayPeriods = pgTable("away_periods", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  startsOn: timestamp("starts_on", { withTimezone: true }).notNull(),
  endsOn: timestamp("ends_on", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("away_periods_household_idx").on(table.householdId, table.startsOn),
]);

// 7. Expenses
export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    payerId: uuid("payer_id")
      .notNull()
      .references(() => users.id),
    title: text("title").notNull(),
    notes: text("notes"),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    currency: text("currency").notNull().default("EGP"),
    category: text("category").notNull().default("general"),
    expenseDate: timestamp("expense_date", { withTimezone: true }).notNull(),
    splitMethod: text("split_method").notNull().default("equal"), // 'equal' | 'exact' | 'percentage' | 'shares'
    status: text("status").notNull().default("active"), // 'active' | 'cancelled' | 'disputed'
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    version: integer("version").notNull().default(1),
    receiptUrl: text("receipt_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("expenses_household_date_idx").on(table.householdId, table.expenseDate),
    index("expenses_receipt_idx").on(table.receiptUrl).where(sql`receipt_url IS NOT NULL`),
  ]
);

// 8. Expense Shares
export const expenseShares = pgTable(
  "expense_shares",
  {
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    shareMinor: bigint("share_minor", { mode: "bigint" }).notNull(),
    splitValue: doublePrecision("split_value"), // weight or percentage, so amount edits can re-split
  },
  (table) => [
    primaryKey({ columns: [table.expenseId, table.userId] }),
  ]
);

// 9. Expense Events (Audit Trail)
export const expenseEvents = pgTable("expense_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  expenseId: uuid("expense_id")
    .notNull()
    .references(() => expenses.id, { onDelete: "cascade" }),
  type: text("type").notNull(), // 'created' | 'edited' | 'cancelled' | 'disputed' | 'resolved'
  actorId: uuid("actor_id")
    .notNull()
    .references(() => users.id),
  diffJson: jsonb("diff_json"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("expense_events_expense_idx").on(table.expenseId, table.createdAt),
]);

// 10. Expense Comments
export const expenseComments = pgTable("expense_comments", {
  id: uuid("id").primaryKey().defaultRandom(),
  expenseId: uuid("expense_id")
    .notNull()
    .references(() => expenses.id, { onDelete: "cascade" }),
  authorId: uuid("author_id")
    .notNull()
    .references(() => users.id),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  index("expense_comments_expense_idx").on(table.expenseId, table.createdAt),
]);

// 11. Settlements
export const settlements = pgTable("settlements", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  fromUser: uuid("from_user")
    .notNull()
    .references(() => users.id),
  toUser: uuid("to_user")
    .notNull()
    .references(() => users.id),
  amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  currency: text("currency").notNull().default("EGP"),
  status: text("status").notNull().default("pending"), // 'pending' | 'confirmed' | 'rejected'
  method: text("method"), // how it was paid, when known
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  confirmedBy: uuid("confirmed_by").references(() => users.id),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("settlements_household_idx").on(table.householdId, table.createdAt),
]);

// 12. Recurring Templates
export const recurringTemplates = pgTable("recurring_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  currency: text("currency").notNull().default("EGP"),
  payerId: uuid("payer_id")
    .notNull()
    .references(() => users.id),
  category: text("category").notNull().default("recurring"),
  splitMethod: text("split_method").notNull().default("equal"),
  participantsJson: jsonb("participants_json"),
  rrule: text("rrule").notNull(), // iCal recurrence rule e.g. FREQ=MONTHLY;BYMONTHDAY=1
  nextRunOn: timestamp("next_run_on", { withTimezone: true }).notNull(),
  active: boolean("active").notNull().default(true),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  index("recurring_household_idx").on(table.householdId),
  index("recurring_due_idx").on(table.nextRunOn).where(sql`active AND deleted_at IS NULL`),
]);

// 13. Notes
export const notes = pgTable("notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  authorId: uuid("author_id")
    .notNull()
    .references(() => users.id),
  recipientId: uuid("recipient_id").references(() => users.id), // null = public to household
  title: text("title"),
  body: text("body").notNull(),
  pinned: boolean("pinned").notNull().default(false),
  visibility: text("visibility").notNull().default("all"), // 'all' | 'private'
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  index("notes_household_idx").on(table.householdId, table.createdAt),
]);

// 14. Note Reads
export const noteReads = pgTable(
  "note_reads",
  {
    noteId: uuid("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.noteId, table.userId] }),
  ]
);

// 15. Chores
export const chores = pgTable("chores", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description"),
  rotationJson: jsonb("rotation_json"), // array of userIds
  frequency: text("frequency").notNull().default("weekly"),
  isActive: boolean("is_active").notNull().default(true),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("chores_household_idx").on(table.householdId),
]);

// 16. Chore Assignments
export const choreAssignments = pgTable("chore_assignments", {
  id: uuid("id").primaryKey().defaultRandom(),
  choreId: uuid("chore_id")
    .notNull()
    .references(() => chores.id, { onDelete: "cascade" }),
  assigneeId: uuid("assignee_id")
    .notNull()
    .references(() => users.id),
  dueOn: timestamp("due_on", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("pending"), // 'pending' | 'completed' | 'skipped'
  completedAt: timestamp("completed_at", { withTimezone: true }),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("chore_assignments_chore_idx").on(table.choreId, table.dueOn),
]);

// 17. Shopping Items
export const shoppingItems = pgTable("shopping_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  qty: text("qty").default("1"),
  addedBy: uuid("added_by")
    .notNull()
    .references(() => users.id),
  boughtBy: uuid("bought_by").references(() => users.id),
  boughtAt: timestamp("bought_at", { withTimezone: true }),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  index("shopping_items_household_idx").on(table.householdId, table.createdAt),
]);

// 18. Polls
export const polls = pgTable("polls", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  question: text("question").notNull(),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  closesAt: timestamp("closes_at", { withTimezone: true }),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("polls_household_idx").on(table.householdId, table.createdAt),
]);

// 19. Poll Options
export const pollOptions = pgTable("poll_options", {
  id: uuid("id").primaryKey().defaultRandom(),
  pollId: uuid("poll_id")
    .notNull()
    .references(() => polls.id, { onDelete: "cascade" }),
  optionText: text("option_text").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("poll_options_poll_idx").on(table.pollId),
]);

// 20. Poll Votes
export const pollVotes = pgTable(
  "poll_votes",
  {
    pollOptionId: uuid("poll_option_id")
      .notNull()
      .references(() => pollOptions.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.pollOptionId, table.userId] }),
  ]
);

// 21. Sync Operations (Idempotency Table)
export const syncOperations = pgTable(
  "sync_operations",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    operationId: uuid("operation_id").notNull(),
    payloadHash: text("payload_hash").notNull(),
    resultJson: jsonb("result_json").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.operationId] }),
    index("sync_operations_processed_idx").on(table.processedAt),
  ]
);

// 22. Change Log (Server Sync Cursor)
export const changeLog = pgTable(
  "change_log",
  {
    seq: bigserial("seq", { mode: "bigint" }).primaryKey(),
    householdId: uuid("household_id").notNull(),
    entityType: text("entity_type").notNull(), // 'expense' | 'settlement' | 'note' | 'shopping_item' | 'chore' | etc.
    entityId: uuid("entity_id").notNull(),
    op: text("op").notNull(), // 'upsert' | 'delete'
    version: integer("version").notNull(),
    // Writing transaction. Pull uses it to hold back rows an earlier, still-open transaction may precede.
    txid: xid8("txid").default(sql`pg_current_xact_id()`),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("change_log_household_seq_idx").on(table.householdId, table.seq),
    index("change_log_created_idx").on(table.createdAt),
  ]
);

// 23. Sync State (single row): highest change_log seq removed by pruning
export const syncState = pgTable("sync_state", {
  id: integer("id").primaryKey().default(1),
  prunedThrough: bigint("pruned_through", { mode: "bigint" }).notNull(),
});

// 24. Rate Limits (fixed windows shared by all serverless instances)
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("rate_limits_reset_idx").on(table.resetAt)]
);
