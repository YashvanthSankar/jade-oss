-- due/start are calendar dates. Earlier rows held UTC midnight, so convert in UTC, not the session time zone.
ALTER TABLE "tasks" ALTER COLUMN "due" SET DATA TYPE date USING ("due" AT TIME ZONE 'UTC')::date;--> statement-breakpoint
ALTER TABLE "tasks" ALTER COLUMN "start" SET DATA TYPE date USING ("start" AT TIME ZONE 'UTC')::date;
