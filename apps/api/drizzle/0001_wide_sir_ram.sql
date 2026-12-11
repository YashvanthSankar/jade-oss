CREATE INDEX "activity_group_idx" ON "activity" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "activity_undo_of_idx" ON "activity" USING btree ("undo_of");