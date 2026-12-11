-- Task 35: `npx jadectl connect` device-authorization requests (device code hashed; keys sealed until the one poll).
CREATE TABLE "connect_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_code_hash" text NOT NULL,
	"user_code" text NOT NULL,
	"client_name" text NOT NULL,
	"hostname" text NOT NULL,
	"tools" text[] NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"workspace_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"last_polled_at" timestamp with time zone,
	"client_ip" text,
	"client_net" text,
	"key_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"skipped" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"keys_ciphertext" "bytea",
	"keys_iv" "bytea",
	"keys_tag" "bytea",
	CONSTRAINT "connect_requests_device_code_hash_unique" UNIQUE("device_code_hash"),
	CONSTRAINT "connect_requests_status_ck" CHECK ("connect_requests"."status" in ('pending','approved','denied','consumed','expired')),
	CONSTRAINT "connect_requests_user_code_ck" CHECK ("connect_requests"."user_code" ~ '^[A-Z0-9]{8}$')
);
--> statement-breakpoint
ALTER TABLE "connect_requests" ADD CONSTRAINT "connect_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connect_requests" ADD CONSTRAINT "connect_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connect_requests_open_code_uq" ON "connect_requests" USING btree ("user_code") WHERE "connect_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "connect_requests_expires_idx" ON "connect_requests" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "connect_requests_created_idx" ON "connect_requests" USING btree ("created_at");