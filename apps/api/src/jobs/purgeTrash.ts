import { sql } from "drizzle-orm";
import type { Db } from "../db/client.js";

/** How long a deleted task stays in the Trash (the Trash list shows exactly this window). */
export const TRASH_DAYS = 30;

const DAY_MS = 24 * 3600 * 1000;

/**
 * Empties the Trash of tasks deleted more than TRASH_DAYS ago, for every workspace, in batches.
 *
 * A plain hard delete of the task rows, on purpose (no ops-engine op, no activity row):
 * - the spec's "emptying Trash" is the one irreversible action; these tasks already left every view
 *   30 days ago, so a purge row in each workspace's live feed would only be noise;
 * - the activity history stays (entity ids are text, not foreign keys): an old Undo of the delete now
 *   answers not_found, and the changes feed sends a tombstone, both paths that already exist;
 * - sub-tasks of a purged parent keep living with no parent (parent_id is ON DELETE SET NULL).
 * `deleted_at < cutoff` is repeated on the outer DELETE so a task restored while the batch was being
 * picked is re-checked against its newest row version and survives. Returns how many tasks were removed.
 */
export async function purgeTrash(db: Pick<Db, "execute">, opts: { now?: Date; days?: number; batch?: number } = {}): Promise<number> {
  const cutoff = new Date((opts.now ?? new Date()).getTime() - (opts.days ?? TRASH_DAYS) * DAY_MS).toISOString();
  const batch = Math.max(1, opts.batch ?? 500);
  let total = 0;
  for (;;) {
    const res = await db.execute(sql`
      DELETE FROM tasks
      WHERE deleted_at < ${cutoff}::timestamptz
        AND id IN (
          SELECT id FROM tasks
          WHERE deleted_at < ${cutoff}::timestamptz
          ORDER BY deleted_at
          LIMIT ${batch}
          FOR UPDATE SKIP LOCKED
        )
      RETURNING id`);
    const n = (Array.isArray(res) ? res : (res as unknown as { rows: unknown[] }).rows).length;
    total += n;
    if (n < batch) return total;
  }
}
