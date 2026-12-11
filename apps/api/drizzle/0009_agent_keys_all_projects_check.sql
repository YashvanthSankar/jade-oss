-- A key for all projects keeps no list of its own (Task 17b). Nothing writes both today; clear any such list first.
UPDATE "agent_keys" SET "project_ids" = '{}' WHERE "all_projects" AND cardinality("project_ids") > 0;--> statement-breakpoint
ALTER TABLE "agent_keys" ADD CONSTRAINT "agent_keys_all_projects_ck" CHECK (not "agent_keys"."all_projects" or cardinality("agent_keys"."project_ids") = 0);
