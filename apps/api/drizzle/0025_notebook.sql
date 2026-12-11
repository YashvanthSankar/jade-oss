-- Notebook N1/N2: decisions, page blocks and their history, comments and read receipts, brief deliveries, agent events, repo imports; memory path globs and import origin.
CREATE TABLE "block_versions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"action" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"author_type" text NOT NULL,
	"author_id" text,
	"author_name" text NOT NULL,
	"run_id" uuid,
	"session_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "block_versions_entity_ck" CHECK ("block_versions"."entity_type" in ('block','decision')),
	CONSTRAINT "block_versions_action_ck" CHECK ("block_versions"."action" in ('create','update','delete','restore')),
	CONSTRAINT "block_versions_author_ck" CHECK ("block_versions"."author_type" in ('user','agent','ai'))
);
--> statement-breakpoint
CREATE TABLE "brief_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"agent_key_id" text,
	"run_id" uuid,
	"session_id" text,
	"client" text,
	"budget" integer NOT NULL,
	"tokens" integer NOT NULL,
	"items" jsonb NOT NULL,
	"left_out" integer DEFAULT 0 NOT NULL,
	"memory_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comment_deliveries" (
	"comment_id" uuid NOT NULL,
	"agent_key_id" text NOT NULL,
	"agent_name" text NOT NULL,
	"run_id" uuid,
	"via" text NOT NULL,
	"delivered_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comment_deliveries_comment_id_agent_key_id_pk" PRIMARY KEY("comment_id","agent_key_id"),
	CONSTRAINT "comment_deliveries_via_ck" CHECK ("comment_deliveries"."via" in ('brief','mcp','rest'))
);
--> statement-breakpoint
CREATE TABLE "decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"number" integer NOT NULL,
	"statement" text NOT NULL,
	"why" text,
	"step" integer,
	"origin" text DEFAULT 'manual' NOT NULL,
	"group_id" uuid,
	"run_id" uuid,
	"session_id" text,
	"author_type" text NOT NULL,
	"author_user_id" uuid,
	"author_agent_key_id" text,
	"author_name" text NOT NULL,
	"promoted_memory_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "decisions_statement_len_ck" CHECK (char_length("decisions"."statement") between 1 and 500),
	CONSTRAINT "decisions_why_len_ck" CHECK ("decisions"."why" is null or char_length("decisions"."why") <= 2000),
	CONSTRAINT "decisions_origin_ck" CHECK ("decisions"."origin" in ('manual','answer','checkpoint')),
	CONSTRAINT "decisions_author_ck" CHECK ("decisions"."author_type" in ('user','agent','ai'))
);
--> statement-breakpoint
CREATE TABLE "notebook_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"run_id" uuid,
	"agent_key_id" text,
	"actor_name" text NOT NULL,
	"session_id" text,
	"client" text,
	"kind" text NOT NULL,
	"body" text,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notebook_events_kind_ck" CHECK ("notebook_events"."kind" in ('progress','files','failure','presence'))
);
--> statement-breakpoint
CREATE TABLE "page_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"page_kind" text NOT NULL,
	"section" text NOT NULL,
	"kind" text DEFAULT 'text' NOT NULL,
	"body" jsonb NOT NULL,
	"position" double precision DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"author_type" text NOT NULL,
	"author_user_id" uuid,
	"author_agent_key_id" text,
	"author_name" text NOT NULL,
	"edited_by_type" text,
	"edited_by_name" text,
	"run_id" uuid,
	"session_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "page_blocks_page_kind_ck" CHECK ("page_blocks"."page_kind" in ('task','project')),
	CONSTRAINT "page_blocks_page_task_ck" CHECK (("page_blocks"."page_kind" = 'task') = ("page_blocks"."task_id" is not null)),
	CONSTRAINT "page_blocks_section_ck" CHECK ("page_blocks"."section" in ('summary','plan','note','architecture','overview','handoff')),
	CONSTRAINT "page_blocks_kind_ck" CHECK ("page_blocks"."kind" in ('text','heading','todo','step','link')),
	CONSTRAINT "page_blocks_author_ck" CHECK ("page_blocks"."author_type" in ('user','agent','ai'))
);
--> statement-breakpoint
CREATE TABLE "page_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"block_id" uuid,
	"parent_id" uuid,
	"anchor" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"body" text NOT NULL,
	"author_type" text NOT NULL,
	"author_user_id" uuid,
	"author_agent_key_id" text,
	"author_name" text NOT NULL,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "page_comments_body_len_ck" CHECK (char_length("page_comments"."body") between 1 and 2000),
	CONSTRAINT "page_comments_author_ck" CHECK ("page_comments"."author_type" in ('user','agent','ai'))
);
--> statement-breakpoint
CREATE TABLE "project_imports" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"repo" text,
	"claude_md" text[] DEFAULT '{}'::text[] NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"imported_by_type" text NOT NULL,
	"imported_by_name" text NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "memory_entries" ADD COLUMN "paths" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_entries" ADD COLUMN "origin" text;--> statement-breakpoint
ALTER TABLE "memory_entries" ADD COLUMN "import_key" text;--> statement-breakpoint
ALTER TABLE "block_versions" ADD CONSTRAINT "block_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "block_versions" ADD CONSTRAINT "block_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "block_versions" ADD CONSTRAINT "block_versions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brief_deliveries" ADD CONSTRAINT "brief_deliveries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brief_deliveries" ADD CONSTRAINT "brief_deliveries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brief_deliveries" ADD CONSTRAINT "brief_deliveries_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brief_deliveries" ADD CONSTRAINT "brief_deliveries_agent_key_id_agent_keys_key_id_fk" FOREIGN KEY ("agent_key_id") REFERENCES "public"."agent_keys"("key_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brief_deliveries" ADD CONSTRAINT "brief_deliveries_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_deliveries" ADD CONSTRAINT "comment_deliveries_comment_id_page_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."page_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_deliveries" ADD CONSTRAINT "comment_deliveries_agent_key_id_agent_keys_key_id_fk" FOREIGN KEY ("agent_key_id") REFERENCES "public"."agent_keys"("key_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_deliveries" ADD CONSTRAINT "comment_deliveries_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_author_agent_key_id_agent_keys_key_id_fk" FOREIGN KEY ("author_agent_key_id") REFERENCES "public"."agent_keys"("key_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_promoted_memory_id_memory_entries_id_fk" FOREIGN KEY ("promoted_memory_id") REFERENCES "public"."memory_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notebook_events" ADD CONSTRAINT "notebook_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notebook_events" ADD CONSTRAINT "notebook_events_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notebook_events" ADD CONSTRAINT "notebook_events_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notebook_events" ADD CONSTRAINT "notebook_events_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notebook_events" ADD CONSTRAINT "notebook_events_agent_key_id_agent_keys_key_id_fk" FOREIGN KEY ("agent_key_id") REFERENCES "public"."agent_keys"("key_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_blocks" ADD CONSTRAINT "page_blocks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_blocks" ADD CONSTRAINT "page_blocks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_blocks" ADD CONSTRAINT "page_blocks_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_blocks" ADD CONSTRAINT "page_blocks_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_blocks" ADD CONSTRAINT "page_blocks_author_agent_key_id_agent_keys_key_id_fk" FOREIGN KEY ("author_agent_key_id") REFERENCES "public"."agent_keys"("key_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_blocks" ADD CONSTRAINT "page_blocks_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_block_id_page_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."page_blocks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_parent_id_page_comments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."page_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_author_agent_key_id_agent_keys_key_id_fk" FOREIGN KEY ("author_agent_key_id") REFERENCES "public"."agent_keys"("key_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_imports" ADD CONSTRAINT "project_imports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_imports" ADD CONSTRAINT "project_imports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "block_versions_entity_uq" ON "block_versions" USING btree ("entity_type","entity_id","version");--> statement-breakpoint
CREATE INDEX "block_versions_task_idx" ON "block_versions" USING btree ("task_id","id");--> statement-breakpoint
CREATE INDEX "block_versions_project_idx" ON "block_versions" USING btree ("project_id","id");--> statement-breakpoint
CREATE INDEX "brief_deliveries_project_idx" ON "brief_deliveries" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "brief_deliveries_task_idx" ON "brief_deliveries" USING btree ("task_id","created_at");--> statement-breakpoint
CREATE INDEX "brief_deliveries_memory_idx" ON "brief_deliveries" USING gin ("memory_ids");--> statement-breakpoint
CREATE INDEX "brief_deliveries_created_idx" ON "brief_deliveries" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "decisions_task_number_uq" ON "decisions" USING btree ("task_id","number") WHERE "decisions"."task_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "decisions_project_number_uq" ON "decisions" USING btree ("project_id","number") WHERE "decisions"."task_id" is null;--> statement-breakpoint
CREATE INDEX "decisions_project_idx" ON "decisions" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "notebook_events_task_idx" ON "notebook_events" USING btree ("task_id","id");--> statement-breakpoint
CREATE INDEX "notebook_events_project_idx" ON "notebook_events" USING btree ("project_id","kind","created_at");--> statement-breakpoint
CREATE INDEX "notebook_events_created_idx" ON "notebook_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "page_blocks_task_idx" ON "page_blocks" USING btree ("task_id","section","position");--> statement-breakpoint
CREATE INDEX "page_blocks_project_idx" ON "page_blocks" USING btree ("project_id","page_kind","section","position");--> statement-breakpoint
CREATE INDEX "page_comments_task_idx" ON "page_comments" USING btree ("task_id","created_at");--> statement-breakpoint
CREATE INDEX "page_comments_project_idx" ON "page_comments" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "memory_import_key_uq" ON "memory_entries" USING btree ("project_id","import_key") WHERE "memory_entries"."import_key" is not null;--> statement-breakpoint
ALTER TABLE "memory_entries" ADD CONSTRAINT "memory_origin_ck" CHECK ("memory_entries"."origin" is null or "memory_entries"."origin" in ('import'));