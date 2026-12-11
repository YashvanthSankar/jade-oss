-- Agent mission control + claim leases (Task 25): agent runs and their events, activity rows tagged with the run,
-- the workspace's claim lease, and the MCP client a key last connected with. Adds only; no live data is rewritten.
CREATE TABLE "agent_run_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"body" text,
	"data" jsonb,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"actor_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_events_kind_ck" CHECK ("agent_run_events"."kind" in ('claim','progress','question','answer','pause','resume','handoff','take_back','expired','loop','end')),
	CONSTRAINT "agent_run_events_actor_ck" CHECK ("agent_run_events"."actor_type" in ('user','agent','system'))
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_key_id" text NOT NULL,
	"agent_name" text NOT NULL,
	"task_id" uuid NOT NULL,
	"client" text,
	"repo" text,
	"branch" text,
	"state" text DEFAULT 'working' NOT NULL,
	"last_note" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"outcome" text,
	"paused_at" timestamp with time zone,
	"paused_by" uuid,
	"loop_flag" jsonb,
	"question" text,
	"asked_at" timestamp with time zone,
	"answer" text,
	"answered_at" timestamp with time zone,
	"answered_by" uuid,
	"answer_seen_at" timestamp with time zone,
	"usage" jsonb,
	"handed_to" text,
	CONSTRAINT "agent_runs_state_ck" CHECK ("agent_runs"."state" in ('working','waiting_on_you','paused','ended')),
	CONSTRAINT "agent_runs_outcome_ck" CHECK ("agent_runs"."outcome" is null or "agent_runs"."outcome" in ('done','released','expired','taken_back','handed_off','cancelled','reassigned','undone','revoked')),
	CONSTRAINT "agent_runs_ended_ck" CHECK (("agent_runs"."state" = 'ended') = ("agent_runs"."ended_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "activity" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_keys" ADD COLUMN "last_client" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "claim_lease_minutes" integer DEFAULT 120 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_run_events" ADD CONSTRAINT "agent_run_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_events" ADD CONSTRAINT "agent_run_events_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_events" ADD CONSTRAINT "agent_run_events_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_agent_key_id_agent_keys_key_id_fk" FOREIGN KEY ("agent_key_id") REFERENCES "public"."agent_keys"("key_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_paused_by_users_id_fk" FOREIGN KEY ("paused_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_answered_by_users_id_fk" FOREIGN KEY ("answered_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_handed_to_agent_keys_key_id_fk" FOREIGN KEY ("handed_to") REFERENCES "public"."agent_keys"("key_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_run_events_run_idx" ON "agent_run_events" USING btree ("run_id","seq");--> statement-breakpoint
CREATE INDEX "agent_run_events_task_idx" ON "agent_run_events" USING btree ("task_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_runs_live_uq" ON "agent_runs" USING btree ("agent_key_id","task_id") WHERE "agent_runs"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "agent_runs_ws_live_idx" ON "agent_runs" USING btree ("workspace_id","lease_expires_at") WHERE "agent_runs"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "agent_runs_ws_started_idx" ON "agent_runs" USING btree ("workspace_id","started_at");--> statement-breakpoint
CREATE INDEX "agent_runs_task_idx" ON "agent_runs" USING btree ("task_id","started_at");--> statement-breakpoint
CREATE INDEX "activity_run_idx" ON "activity" USING btree ("run_id") WHERE "activity"."run_id" is not null;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_claim_lease_ck" CHECK ("workspaces"."claim_lease_minutes" between 15 and 1440);--> statement-breakpoint
-- Claims that exist today become live runs with a fresh lease (2 hours), so nothing held right now expires at once.
INSERT INTO "agent_runs" ("workspace_id", "agent_key_id", "agent_name", "task_id", "client", "started_at", "last_seen_at", "lease_expires_at")
SELECT t."workspace_id", k."key_id", k."name", t."id", k."last_client", t."updated_at", now(), now() + interval '120 minutes'
FROM "tasks" t
JOIN "agent_keys" k ON k."key_id" = t."assignee_agent_key_id"
WHERE t."status" = 'in_progress' AND t."deleted_at" IS NULL AND k."revoked_at" IS NULL
ON CONFLICT DO NOTHING;
