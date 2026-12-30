import { and, asc, eq, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { db, households, memberships, recurringTemplates, Tx } from "../db/index.js";
import {
  anchorSchedule,
  calculateShares,
  firstOccurrence,
  formatSchedule,
  localDay,
  nextOccurrence,
  ParticipantShareInput,
  parseSchedule,
  safeTimeZone,
  SplitMethod,
} from "../domain/index.js";
import { ApiError } from "../errors.js";
import { assertMembers, assertVersion, recordChange, resolveCurrency, visibleTo } from "../lib/access.js";
import { toJson } from "../lib/json.js";
import { errorFields, log } from "../lib/log.js";
import { assertMayChangeSplit, seesSplit, visibleShares } from "../lib/privacy.js";
import * as schemas from "../schemas.js";
import { ExpenseService } from "./expense.service.js";
import { Notifications } from "./notification.service.js";

type Template = typeof recurringTemplates.$inferSelect;

/** Missed runs are caught up, but a very old template can't flood the ledger in one sweep. */
const MAX_RUNS_PER_SWEEP = 31;
const HALF_DAY_MS = 12 * 3_600_000;

/** Today's date in the household's time zone, as midnight UTC. */
async function householdDay(tx: Tx, householdId: string, instant: Date) {
  const [household] = await tx
    .select({ timezone: households.timezone })
    .from(households)
    .where(eq(households.id, householdId));
  return localDay(instant, safeTimeZone(household?.timezone));
}

/** Works out the first run. A plain date is used as is; an instant is read in the household's zone. */
async function plan(tx: Tx, householdId: string, rrule: string, startsOn: string | undefined) {
  const start =
    startsOn && /^\d{4}-\d{2}-\d{2}$/.test(startsOn)
      ? new Date(`${startsOn}T00:00:00.000Z`)
      : await householdDay(tx, householdId, startsOn ? new Date(startsOn) : new Date());
  const schedule = anchorSchedule(parseSchedule(rrule), start);
  return { rrule: formatSchedule(schedule), nextRunOn: firstOccurrence(schedule, start) };
}

async function lockTemplate(tx: Tx, id: string, actorId: string): Promise<Template> {
  const [row] = await tx
    .select({ template: recurringTemplates })
    .from(recurringTemplates)
    .innerJoin(memberships, visibleTo(actorId, recurringTemplates.householdId))
    .where(and(eq(recurringTemplates.id, id), isNull(recurringTemplates.deletedAt)))
    .for("update", { of: recurringTemplates });
  if (!row) throw ApiError.notFound("Recurring expense not found");
  return row.template;
}

async function save(tx: Tx, template: Template, changes: Partial<Template>, op: "upsert" | "delete" = "upsert") {
  const [updated] = await tx
    .update(recurringTemplates)
    .set({ ...changes, version: template.version + 1, updatedAt: new Date() })
    .where(eq(recurringTemplates.id, template.id))
    .returning();
  await recordChange(tx, "recurring_template", updated, op);
  return updated;
}

/** Follows the same rule as expenses. Templates don't record who added them, so only the payer sees the split. */
export function presentRecurring({ participantsJson, deletedAt: _deleted, ...rest }: Template, viewerId: string) {
  const participants = (participantsJson as ParticipantShareInput[] | null) ?? [];
  return {
    ...rest,
    participants: visibleShares(rest, participants, viewerId),
    splitHidden: !seesSplit(rest, viewerId),
  };
}

export class RecurringService {
  static async create(input: z.output<typeof schemas.createRecurring> & { householdId: string }, actorId: string) {
    calculateShares(input.amountMinor, input.splitMethod, input.participants); // rejects a bad split now
    return db.transaction(async (tx) => {
      const currency = await resolveCurrency(tx, input.householdId, input.currency);
      await assertMembers(tx, input.householdId, [
        input.payerId,
        ...input.participants.map((p) => p.userId),
      ]);
      const { startsOn, participants, ...fields } = input;
      const [template] = await tx
        .insert(recurringTemplates)
        .values({
          ...fields,
          ...(await plan(tx, input.householdId, input.rrule, startsOn)),
          currency,
          participantsJson: toJson(participants),
        })
        .returning();
      await recordChange(tx, "recurring_template", template);
      return presentRecurring(template, actorId);
    });
  }

  static async list(householdId: string, viewerId: string) {
    const rows = await db
      .select()
      .from(recurringTemplates)
      .where(and(eq(recurringTemplates.householdId, householdId), isNull(recurringTemplates.deletedAt)))
      .orderBy(asc(recurringTemplates.nextRunOn), recurringTemplates.id);
    return rows.map((r) => presentRecurring(r, viewerId));
  }

  static async update(id: string, actorId: string, data: z.output<typeof schemas.updateRecurring>) {
    return db.transaction(async (tx) => {
      const existing = await lockTemplate(tx, id, actorId);
      const { baseVersion, startsOn, rrule, participants, ...fields } = data;
      assertVersion(presentRecurring(existing, actorId), baseVersion);
      assertMayChangeSplit(existing, data, actorId);

      const newParticipants = participants ?? (existing.participantsJson as ParticipantShareInput[]);
      calculateShares(
        data.amountMinor ?? existing.amountMinor,
        data.splitMethod ?? (existing.splitMethod as SplitMethod),
        newParticipants
      );
      await assertMembers(tx, existing.householdId, [
        data.payerId ?? existing.payerId,
        ...newParticipants.map((p) => p.userId),
      ]);

      let timing: { rrule?: string; nextRunOn?: Date } = {};
      if (rrule || startsOn) {
        timing = await plan(tx, existing.householdId, rrule ?? existing.rrule, startsOn);
      } else if (data.active && !existing.active) {
        // Resuming skips the runs missed while paused.
        const schedule = parseSchedule(existing.rrule);
        const today = await householdDay(tx, existing.householdId, new Date());
        let nextRunOn = existing.nextRunOn;
        while (nextRunOn < today) nextRunOn = nextOccurrence(schedule, nextRunOn);
        timing = { nextRunOn };
      }

      const changes = Object.fromEntries(
        Object.entries({
          ...fields,
          ...timing,
          participantsJson: participants && toJson(participants),
        }).filter(([, value]) => value !== undefined)
      );
      return presentRecurring(await save(tx, existing, changes), actorId);
    });
  }

  static async remove(id: string, actorId: string) {
    return db.transaction(async (tx) => {
      const existing = await lockTemplate(tx, id, actorId);
      await save(tx, existing, { active: false, deletedAt: new Date() }, "delete");
      return { success: true };
    });
  }

  /** Creates every expense that is due. One failing template never stops the others. */
  static async runDue(now = new Date()) {
    const due = await db
      .select({ id: recurringTemplates.id })
      .from(recurringTemplates)
      .where(
        and(
          eq(recurringTemplates.active, true),
          isNull(recurringTemplates.deletedAt),
          // Zones run up to 14 hours ahead of UTC; runTemplate checks the household's own date.
          lte(recurringTemplates.nextRunOn, new Date(now.getTime() + 14 * 3_600_000))
        )
      )
      .orderBy(asc(recurringTemplates.nextRunOn));

    let created = 0;
    let failed = 0;
    for (const { id } of due) {
      try {
        const added = await db.transaction((tx) => this.runTemplate(tx, id, now));
        Notifications.recurringAdded(added);
        created += added.length;
      } catch (err) {
        failed++;
        log("error", "recurring expense failed", { templateId: id, ...errorFields(err) });
      }
    }
    return { created, failed };
  }

  private static async runTemplate(tx: Tx, id: string, now: Date) {
    const added: Awaited<ReturnType<typeof ExpenseService.createExpense>>[] = [];
    // Re-read under a lock: if two sweeps overlap, the second skips or finds nothing due.
    const [template] = await tx
      .select()
      .from(recurringTemplates)
      .where(
        and(
          eq(recurringTemplates.id, id),
          eq(recurringTemplates.active, true),
          isNull(recurringTemplates.deletedAt)
        )
      )
      .for("update", { skipLocked: true });
    if (!template) return added;
    const today = await householdDay(tx, template.householdId, now);
    if (template.nextRunOn > today) return added;

    const present = new Set(
      (
        await tx
          .select({ userId: memberships.userId, status: memberships.status })
          .from(memberships)
          .where(eq(memberships.householdId, template.householdId))
      )
        .filter((m) => m.status !== "left")
        .map((m) => m.userId)
    );
    const all = (template.participantsJson as ParticipantShareInput[] | null) ?? [];
    const participants = all.filter((p) => present.has(p.userId));
    const method = template.splitMethod as SplitMethod;
    // Equal and weighted splits still work without a leaver. Fixed parts need a person to redo them.
    const canSplit = participants.length === all.length || method === "equal" || method === "shares";
    if (!present.has(template.payerId) || participants.length === 0 || !canSplit) {
      await save(tx, template, { active: false });
      log("warn", "recurring expense paused because a member left", { templateId: id });
      return added;
    }

    const schedule = parseSchedule(template.rrule);
    let nextRunOn = template.nextRunOn;
    while (nextRunOn <= today && added.length < MAX_RUNS_PER_SWEEP) {
      const expense = await ExpenseService.createExpense(
        {
          householdId: template.householdId,
          payerId: template.payerId,
          createdBy: template.payerId,
          title: template.title,
          amountMinor: template.amountMinor,
          currency: template.currency,
          category: template.category,
          // Midday, so the date reads the same in nearly every time zone.
          expenseDate: new Date(nextRunOn.getTime() + HALF_DAY_MS).toISOString(),
          splitMethod: method,
          participants: participants.map((p) => ({
            userId: p.userId,
            exactMinor: p.exactMinor === undefined ? undefined : BigInt(p.exactMinor),
            percentage: p.percentage,
            shares: p.shares,
          })),
        },
        tx
      );
      added.push(expense);
      nextRunOn = nextOccurrence(schedule, nextRunOn);
    }
    await save(tx, template, { nextRunOn });
    return added;
  }
}
