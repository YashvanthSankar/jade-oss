-- Task 27: billing moves from Stripe to Razorpay before any customer paid (0016 was never used in production).
-- Renames keep every row; the new columns are empty. Additive otherwise: no quiesce.
ALTER TABLE "workspace_billing" RENAME COLUMN "stripe_customer_id" TO "razorpay_customer_id";--> statement-breakpoint
ALTER TABLE "workspace_billing" DROP CONSTRAINT "workspace_billing_stripe_customer_id_unique";--> statement-breakpoint
ALTER TABLE "workspace_billing" RENAME COLUMN "stripe_subscription_id" TO "razorpay_subscription_id";--> statement-breakpoint
ALTER TABLE "workspace_billing" RENAME CONSTRAINT "workspace_billing_stripe_subscription_id_unique" TO "workspace_billing_razorpay_subscription_id_unique";--> statement-breakpoint
ALTER TABLE "workspace_billing" RENAME COLUMN "amount_cents" TO "amount_minor";--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "pending_subscription_id" text;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "pending_plan" text;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "pending_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "short_url" text;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "paid_count" integer;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "seat_sync_error" text;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD CONSTRAINT "workspace_billing_pending_subscription_id_unique" UNIQUE("pending_subscription_id");--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD CONSTRAINT "workspace_billing_pending_plan_ck" CHECK ("workspace_billing"."pending_plan" is null or "workspace_billing"."pending_plan" in ('solo','team'));--> statement-breakpoint
ALTER TABLE "billing_founder_slots" RENAME COLUMN "checkout_session_id" TO "subscription_id";
