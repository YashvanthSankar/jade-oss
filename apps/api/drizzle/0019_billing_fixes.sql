ALTER TABLE "workspace_billing" ADD COLUMN "billing_owner_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "paid_through" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "billing_lock_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "notice" text;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "notice_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "subscription_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD CONSTRAINT "workspace_billing_billing_owner_id_users_id_fk" FOREIGN KEY ("billing_owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- A plan already active and charged has paid up to its current period end (dev data only: billing never shipped).
UPDATE "workspace_billing" SET "paid_through" = "current_period_end" WHERE "state" = 'active' AND coalesce("paid_count", 0) > 0;
