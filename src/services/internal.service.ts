import { lt, sql } from "drizzle-orm";
import { db, sessions, syncOperations } from "../db/index.js";
import { pruneRateLimits } from "../middleware/rate-limit.js";
import { HouseholdLifeService } from "./household-life.service.js";
import { RecurringService } from "./recurring.service.js";

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

export class InternalService {
  static async runDailySweep() {
    const recurring = await RecurringService.runDue();
    const choreReminders = await HouseholdLifeService.remindDueChores();

    const syncOps = await db.delete(syncOperations).where(lt(syncOperations.processedAt, daysAgo(30)));
    const expiredSessions = await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
    await pruneRateLimits();

    // Remember how far the log was cut, so pull can tell clients that fell behind to resync.
    const { rows } = await db.execute<{ pruned: number }>(sql`
      WITH pruned AS (
        DELETE FROM change_log WHERE created_at < ${daysAgo(90)} RETURNING seq
      ), mark AS (
        INSERT INTO sync_state (id, pruned_through)
        SELECT 1, max(seq) FROM pruned HAVING count(*) > 0
        ON CONFLICT (id) DO UPDATE
          SET pruned_through = greatest(sync_state.pruned_through, excluded.pruned_through)
      )
      SELECT count(*)::int AS pruned FROM pruned`);

    return {
      recurringProcessed: recurring.created,
      recurringFailed: recurring.failed,
      choreReminders,
      syncOperationsPruned: syncOps.rowCount ?? 0,
      sessionsPruned: expiredSessions.rowCount ?? 0,
      changeLogPruned: rows[0].pruned,
    };
  }
}
