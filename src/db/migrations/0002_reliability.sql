CREATE TABLE "rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"reset_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_state" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"pruned_through" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "expense_shares" ALTER COLUMN "split_value" SET DATA TYPE double precision;--> statement-breakpoint
ALTER TABLE "change_log" ADD COLUMN "txid" "xid8" DEFAULT pg_current_xact_id();--> statement-breakpoint
ALTER TABLE "recurring_templates" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "rate_limits_reset_idx" ON "rate_limits" USING btree ("reset_at");--> statement-breakpoint
CREATE INDEX "away_periods_household_idx" ON "away_periods" USING btree ("household_id","starts_on");--> statement-breakpoint
CREATE INDEX "change_log_created_idx" ON "change_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "chore_assignments_chore_idx" ON "chore_assignments" USING btree ("chore_id","due_on");--> statement-breakpoint
CREATE INDEX "chores_household_idx" ON "chores" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "devices_user_idx" ON "devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "devices_token_idx" ON "devices" USING btree ("fcm_token");--> statement-breakpoint
CREATE INDEX "expense_comments_expense_idx" ON "expense_comments" USING btree ("expense_id","created_at");--> statement-breakpoint
CREATE INDEX "expense_events_expense_idx" ON "expense_events" USING btree ("expense_id","created_at");--> statement-breakpoint
CREATE INDEX "expenses_receipt_idx" ON "expenses" USING btree ("receipt_url") WHERE receipt_url IS NOT NULL;--> statement-breakpoint
CREATE INDEX "households_invite_code_idx" ON "households" USING btree ("invite_code_hash");--> statement-breakpoint
CREATE INDEX "notes_household_idx" ON "notes" USING btree ("household_id","created_at");--> statement-breakpoint
CREATE INDEX "poll_options_poll_idx" ON "poll_options" USING btree ("poll_id");--> statement-breakpoint
CREATE INDEX "polls_household_idx" ON "polls" USING btree ("household_id","created_at");--> statement-breakpoint
CREATE INDEX "recurring_household_idx" ON "recurring_templates" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "recurring_due_idx" ON "recurring_templates" USING btree ("next_run_on") WHERE active AND deleted_at IS NULL;--> statement-breakpoint
CREATE INDEX "sessions_token_hash_idx" ON "sessions" USING btree ("refresh_token_hash");--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "settlements_household_idx" ON "settlements" USING btree ("household_id","created_at");--> statement-breakpoint
CREATE INDEX "shopping_items_household_idx" ON "shopping_items" USING btree ("household_id","created_at");--> statement-breakpoint
CREATE INDEX "sync_operations_processed_idx" ON "sync_operations" USING btree ("processed_at");