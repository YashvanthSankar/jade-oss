CREATE TABLE "invite_sends" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"invited_by" uuid,
	"invite_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "email_codes" ADD COLUMN "client_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "is_server_admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invite_sends" ADD CONSTRAINT "invite_sends_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_sends" ADD CONSTRAINT "invite_sends_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invite_sends_by_idx" ON "invite_sends" USING btree ("invited_by","created_at");--> statement-breakpoint
CREATE INDEX "invite_sends_ws_idx" ON "invite_sends" USING btree ("workspace_id","created_at");--> statement-breakpoint
-- The server's admin is whoever owns the oldest workspace (the one first-run setup made); from now on setup sets it.
UPDATE "users" SET "is_server_admin" = true WHERE "id" IN (
  SELECT m."user_id" FROM "members" m
  WHERE m."role" = 'owner' AND m."workspace_id" = (SELECT w."id" FROM "workspaces" w ORDER BY w."created_at", w."id" LIMIT 1)
);
