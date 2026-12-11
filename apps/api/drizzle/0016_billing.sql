CREATE TABLE "billing_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"workspace_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_founder_slots" (
	"slot" integer PRIMARY KEY NOT NULL,
	"workspace_id" uuid,
	"status" text NOT NULL,
	"checkout_session_id" text,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "billing_founder_slots_workspace_id_unique" UNIQUE("workspace_id"),
	CONSTRAINT "billing_founder_slots_slot_ck" CHECK ("billing_founder_slots"."slot" between 1 and 10),
	CONSTRAINT "billing_founder_slots_status_ck" CHECK ("billing_founder_slots"."status" in ('held','used'))
);
--> statement-breakpoint
CREATE TABLE "workspace_billing" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"state" text DEFAULT 'trialing' NOT NULL,
	"exempt" boolean DEFAULT false NOT NULL,
	"trial_ends_at" timestamp with time zone,
	"plan" text,
	"founder_price" boolean DEFAULT false NOT NULL,
	"stripe_customer_id" text,
	"stripe_subscription_id" text,
	"subscription_status" text,
	"subscription_created_at" timestamp with time zone,
	"seats_billed" integer,
	"amount_cents" integer,
	"currency" text,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"past_due_since" timestamp with time zone,
	"lapsed_at" timestamp with time zone,
	"lapse_reason" text,
	"seat_sync_failed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_billing_stripe_customer_id_unique" UNIQUE("stripe_customer_id"),
	CONSTRAINT "workspace_billing_stripe_subscription_id_unique" UNIQUE("stripe_subscription_id"),
	CONSTRAINT "workspace_billing_state_ck" CHECK ("workspace_billing"."state" in ('trialing','active','past_due','lapsed')),
	CONSTRAINT "workspace_billing_plan_ck" CHECK ("workspace_billing"."plan" is null or "workspace_billing"."plan" in ('solo','team')),
	CONSTRAINT "workspace_billing_lapse_reason_ck" CHECK ("workspace_billing"."lapse_reason" is null or "workspace_billing"."lapse_reason" in ('trial_ended','payment_failed','canceled'))
);
--> statement-breakpoint
ALTER TABLE "billing_events" ADD CONSTRAINT "billing_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_founder_slots" ADD CONSTRAINT "billing_founder_slots_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_billing" ADD CONSTRAINT "workspace_billing_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_events_received_idx" ON "billing_events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "workspace_billing_state_idx" ON "workspace_billing" USING btree ("state");--> statement-breakpoint
-- Every workspace that exists at deploy gets a billing row: the server admin's own workspaces (an owner is the
-- admin) are exempt; every other one starts a fresh 14-day trial from now (the deploy). Additive: no existing row
-- changes, so no quiesce is needed.
INSERT INTO "workspace_billing" ("workspace_id", "state", "exempt", "trial_ends_at")
SELECT w."id", 'trialing',
  EXISTS (
    SELECT 1 FROM "members" m JOIN "users" u ON u."id" = m."user_id"
    WHERE m."workspace_id" = w."id" AND m."role" = 'owner' AND u."is_server_admin"
  ),
  now() + interval '14 days'
FROM "workspaces" w
ON CONFLICT ("workspace_id") DO NOTHING;
