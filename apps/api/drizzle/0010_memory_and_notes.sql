-- Project memory and the task timeline (Task 24). pg_trgm finds near-duplicate memory entries.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TABLE "memory_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"status_reason" text,
	"source_type" text NOT NULL,
	"source_user_id" uuid,
	"source_agent_key_id" text,
	"source_name" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	"review_after" timestamp with time zone,
	"superseded_by" uuid,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', text)) STORED,
	CONSTRAINT "memory_kind_ck" CHECK ("memory_entries"."kind" in ('rule','decision','gotcha','where','fact','open_question')),
	CONSTRAINT "memory_status_ck" CHECK ("memory_entries"."status" in ('active','needs_review','superseded','archived')),
	CONSTRAINT "memory_source_ck" CHECK ("memory_entries"."source_type" in ('user','agent','ai')),
	CONSTRAINT "memory_text_len_ck" CHECK (char_length("memory_entries"."text") between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "task_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"kind" text DEFAULT 'note' NOT NULL,
	"body" text NOT NULL,
	"data" jsonb,
	"author_type" text NOT NULL,
	"author_user_id" uuid,
	"author_agent_key_id" text,
	"author_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "task_notes_kind_ck" CHECK ("task_notes"."kind" in ('note','checkpoint','system')),
	CONSTRAINT "task_notes_author_ck" CHECK ("task_notes"."author_type" in ('user','agent','ai','system'))
);
--> statement-breakpoint
ALTER TABLE "memory_entries" ADD CONSTRAINT "memory_entries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_entries" ADD CONSTRAINT "memory_entries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_entries" ADD CONSTRAINT "memory_entries_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_entries" ADD CONSTRAINT "memory_entries_source_agent_key_id_agent_keys_key_id_fk" FOREIGN KEY ("source_agent_key_id") REFERENCES "public"."agent_keys"("key_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_entries" ADD CONSTRAINT "memory_entries_superseded_by_memory_entries_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "public"."memory_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_notes" ADD CONSTRAINT "task_notes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_notes" ADD CONSTRAINT "task_notes_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_notes" ADD CONSTRAINT "task_notes_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_notes" ADD CONSTRAINT "task_notes_author_agent_key_id_agent_keys_key_id_fk" FOREIGN KEY ("author_agent_key_id") REFERENCES "public"."agent_keys"("key_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_ws_project_idx" ON "memory_entries" USING btree ("workspace_id","project_id","status");--> statement-breakpoint
CREATE INDEX "memory_search_idx" ON "memory_entries" USING gin ("search");--> statement-breakpoint
CREATE INDEX "memory_text_trgm_idx" ON "memory_entries" USING gin ("text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "task_notes_task_idx" ON "task_notes" USING btree ("task_id","created_at");