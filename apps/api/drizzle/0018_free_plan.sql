-- Task 27: the founder replaced the 14-day trial with a Free plan (one person, 3 projects, 2 agent keys, 7 days of
-- run history). Every workspace that was on a trial (or had lapsed) is on Free now; the server admin's stay exempt.
-- Plans are called pro and team. No paying customer exists yet (billing never shipped), so no quiesce is needed.
ALTER TABLE "workspace_billing" DROP CONSTRAINT "workspace_billing_state_ck";--> statement-breakpoint
ALTER TABLE "workspace_billing" DROP CONSTRAINT "workspace_billing_plan_ck";--> statement-breakpoint
ALTER TABLE "workspace_billing" DROP CONSTRAINT "workspace_billing_pending_plan_ck";--> statement-breakpoint
ALTER TABLE "workspace_billing" DROP CONSTRAINT "workspace_billing_lapse_reason_ck";--> statement-breakpoint
UPDATE "workspace_billing" SET "state" = 'free', "plan" = NULL WHERE "state" IN ('trialing','lapsed');--> statement-breakpoint
UPDATE "workspace_billing" SET "plan" = 'pro' WHERE "plan" = 'solo';--> statement-breakpoint
UPDATE "workspace_billing" SET "pending_plan" = 'pro' WHERE "pending_plan" = 'solo';--> statement-breakpoint
UPDATE "workspace_billing" SET "lapse_reason" = NULL WHERE "lapse_reason" = 'trial_ended';--> statement-breakpoint
ALTER TABLE "workspace_billing" RENAME COLUMN "lapsed_at" TO "downgraded_at";--> statement-breakpoint
ALTER TABLE "workspace_billing" RENAME COLUMN "lapse_reason" TO "downgrade_reason";--> statement-breakpoint
ALTER TABLE "workspace_billing" DROP COLUMN "trial_ends_at";--> statement-breakpoint
ALTER TABLE "workspace_billing" ALTER COLUMN "state" SET DEFAULT 'free';--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD CONSTRAINT "workspace_billing_state_ck" CHECK ("workspace_billing"."state" in ('free','active','past_due'));--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD CONSTRAINT "workspace_billing_plan_ck" CHECK ("workspace_billing"."plan" is null or "workspace_billing"."plan" in ('pro','team'));--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD CONSTRAINT "workspace_billing_pending_plan_ck" CHECK ("workspace_billing"."pending_plan" is null or "workspace_billing"."pending_plan" in ('pro','team'));--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD CONSTRAINT "workspace_billing_downgrade_reason_ck" CHECK ("workspace_billing"."downgrade_reason" is null or "workspace_billing"."downgrade_reason" in ('payment_failed','canceled'));
