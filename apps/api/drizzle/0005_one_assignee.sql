-- One assignee per task (Ruling 46). Existing rows with both set keep the person.
UPDATE "tasks" SET "assignee_agent_key_id" = NULL WHERE "assignee_user_id" IS NOT NULL AND "assignee_agent_key_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_one_assignee_ck" CHECK ("tasks"."assignee_user_id" is null or "tasks"."assignee_agent_key_id" is null);
