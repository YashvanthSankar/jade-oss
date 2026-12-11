-- jade:quiesce
-- Agent notes become a timeline (Task 24). Until now add_note_to_task and release_task appended each note to the
-- task's description as a stamped paragraph: "\n\n— <key name>, <ISO time>: <text>". This moves every such note
-- into task_notes (author = the key name, matched to the key when exactly one key in the workspace has that name;
-- created_at = the stamp) and leaves the description with the text before the first note (the human part).
--
-- Safety (Ruling 60):
-- - The marker line above makes infra/server-deploy.sh take a pg_dump and stop the old api and worker before it
--   migrates, so no old code appends a note while this runs. The lock below holds tasks still for the whole move
--   (the migration runs in one transaction), so the copy and the rewrite see the same descriptions.
-- - Every description it changes is copied first, untouched, to task_descriptions_pre_0011 (task_id, description).
--   That table is not in schema.ts on purpose: drop it by hand once the move is confirmed.
-- - Text a person typed AFTER the last agent note stays in the description when it can be told apart: the latest
--   agent write of the description (its activity row's after.description) is a prefix of today's description, and
--   what follows has no stamp. Text typed between two agent notes moves with the note before it; the backup table
--   keeps the original either way.
-- - A stamp-like line whose time isn't a real time (say 2026-02-31) doesn't stop the migration: that note is kept
--   with the task's updated_at as its time.
-- Idempotent: a description with no stamp is untouched, and once moved no stamp is left.
LOCK TABLE "tasks" IN EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_descriptions_pre_0011" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"description" text NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
INSERT INTO "task_descriptions_pre_0011" ("task_id", "description")
SELECT t.id, t.description
FROM "tasks" t
WHERE t.description ~ '(^|\n\n)— [^\n]+, [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z: '
ON CONFLICT ("task_id") DO NOTHING;
--> statement-breakpoint
WITH src AS (
  SELECT t.id,
         t.workspace_id,
         t.description,
         t.updated_at,
         (SELECT a.after ->> 'description'
          FROM "activity" a
          WHERE a.workspace_id = t.workspace_id
            AND a.entity_type = 'task'
            AND a.entity_id = t.id::text
            AND a.actor_type = 'agent'
            AND a.undone_at IS NULL
            AND (a.after ->> 'description') IS NOT NULL
          ORDER BY a.id DESC
          LIMIT 1) AS agent_last
  FROM "tasks" t
  WHERE t.description ~ '(^|\n\n)— [^\n]+, [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z: '
),
cut AS (
  -- has_tail: the person's text after the agent's last append can be told apart.
  SELECT s.*,
         (s.agent_last IS NOT NULL
          AND s.agent_last ~ '(^|\n\n)— [^\n]+, [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z: '
          AND length(s.description) > length(s.agent_last)
          AND left(s.description, length(s.agent_last)) = s.agent_last
          AND substr(s.description, length(s.agent_last) + 1) !~ '— [^\n]+, [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z: ') AS has_tail
  FROM src s
),
parts AS (
  SELECT c.id,
         c.workspace_id,
         c.updated_at,
         CASE WHEN c.has_tail THEN c.agent_last ELSE c.description END AS notes_part,
         CASE WHEN c.has_tail THEN btrim(substr(c.description, length(c.agent_last) + 1), ' ' || chr(10)) ELSE '' END AS tail
  FROM cut c
),
heads AS (
  SELECT p.*,
         (regexp_split_to_array(p.notes_part, '\n\n(?=— [^\n]+, [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z: )'))[1] AS first
  FROM parts p
),
notes AS (
  SELECT p.id AS task_id,
         p.workspace_id,
         p.updated_at,
         regexp_match(c.chunk, '^— ([^\n]+), ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z): (.*)$') AS m
  FROM parts p,
       regexp_split_to_table(p.notes_part, '\n\n(?=— [^\n]+, [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z: )') AS c(chunk)
),
stamped AS (
  -- The stamp's time, built without a cast that could fail: checked field by field, then read back.
  SELECT n.*,
         CASE
           WHEN n.m[2] ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]\.[0-9]{3}Z$'
           THEN make_date(substr(n.m[2], 1, 4)::int, substr(n.m[2], 6, 2)::int, 1)::timestamp
                + make_interval(days => substr(n.m[2], 9, 2)::int - 1,
                                hours => substr(n.m[2], 12, 2)::int,
                                mins => substr(n.m[2], 15, 2)::int,
                                secs => substr(n.m[2], 18, 6)::double precision)
         END AS at
  FROM notes n
  WHERE n.m IS NOT NULL
),
moved AS (
  -- A data-modifying WITH always runs, once, in the same snapshot as the UPDATE below.
  INSERT INTO "task_notes" ("workspace_id", "task_id", "kind", "body", "author_type", "author_agent_key_id", "author_name", "created_at")
  SELECT s.workspace_id,
         s.task_id,
         'note',
         btrim(s.m[3], ' ' || chr(10)),
         'agent',
         (SELECT min(k.key_id) FROM "agent_keys" k WHERE k.workspace_id = s.workspace_id AND k.name = s.m[1] HAVING count(*) = 1),
         s.m[1],
         CASE WHEN s.at IS NOT NULL AND to_char(s.at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') = s.m[2] THEN s.at AT TIME ZONE 'UTC' ELSE s.updated_at END
  FROM stamped s
  RETURNING 1
)
UPDATE "tasks" t
SET "description" = CASE
  WHEN h.first ~ '^— [^\n]+, [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z: ' THEN h.tail
  WHEN h.tail = '' THEN rtrim(h.first, ' ' || chr(10))
  ELSE rtrim(h.first, ' ' || chr(10)) || chr(10) || chr(10) || h.tail
END
FROM heads h
WHERE t.id = h.id;
