-- Task 33: discount codes (₹10 for one month of Pro, no renewal) and each workspace's one redemption.
CREATE TABLE "billing_code_redemptions" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"status" text NOT NULL,
	"subscription_id" text,
	"claimed_by" uuid,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "billing_code_redemptions_status_ck" CHECK ("billing_code_redemptions"."status" in ('held','used'))
);
--> statement-breakpoint
CREATE TABLE "billing_codes" (
	"code" text PRIMARY KEY NOT NULL,
	"max_uses" integer NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "billing_codes_code_ck" CHECK ("billing_codes"."code" ~ '^[A-Z0-9-]{8,32}$'),
	CONSTRAINT "billing_codes_max_uses_ck" CHECK ("billing_codes"."max_uses" >= 1),
	CONSTRAINT "billing_codes_uses_ck" CHECK ("billing_codes"."uses" >= 0)
);
--> statement-breakpoint
ALTER TABLE "billing_code_redemptions" ADD CONSTRAINT "billing_code_redemptions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_code_redemptions" ADD CONSTRAINT "billing_code_redemptions_code_billing_codes_code_fk" FOREIGN KEY ("code") REFERENCES "public"."billing_codes"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_code_redemptions" ADD CONSTRAINT "billing_code_redemptions_claimed_by_users_id_fk" FOREIGN KEY ("claimed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_codes" ADD CONSTRAINT "billing_codes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_code_redemptions_code_idx" ON "billing_code_redemptions" USING btree ("code","status");--> statement-breakpoint
CREATE INDEX "billing_code_redemptions_claimed_by_idx" ON "billing_code_redemptions" USING btree ("claimed_by","status");