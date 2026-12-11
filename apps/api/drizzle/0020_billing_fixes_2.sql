ALTER TABLE "workspace_billing" ADD COLUMN "billing_lock_token" text;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "cancel_queue" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "refund_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD COLUMN "founder_overflow_at" timestamp with time zone;