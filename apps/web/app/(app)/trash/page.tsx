"use client";

import { useCallback, useEffect, useState } from "react";
import { TrashList } from "@/components/TrashList";
import { ViewHeader } from "@/components/ViewHeader";
import t from "@/components/trash.module.css";
import { errorText } from "@/lib/actions";
import { getTrash, restoreTask, undoGroup, type TrashData } from "@/lib/api";
import { receipt } from "@/lib/memory";
import { store, useJade } from "@/lib/store";
import { trashFinding } from "@/lib/trash";
import { ui } from "@/lib/ui";
import { useNow } from "@/lib/useNow";

/**
 * The Trash (Task 28): tasks deleted in the last 30 days (with the days each has left before it is emptied), and
 * projects and memory entries archived in that time. Restore uses the paths that already exist: a task's restore, and
 * for a project or a memory entry the Undo of the change that archived it, which puts back exactly what was there (an
 * agent's rule a person rejected goes back to waiting, never to approved). Each restore has a receipt with Undo.
 * Owners and members restore; viewers can look.
 */
export default function TrashPage() {
  const role = useJade((s) => s.role);
  const projects = useJade((s) => s.projects);
  // Deletes and restores elsewhere (another tab, an agent, Ask Jade) change these; the list reloads when they move.
  const pulse = useJade(
    (s) => `${Object.keys(s.base).length}:${Object.keys(s.tombs).length}:${Object.values(s.projects).filter((p) => p.archivedAt).length}:${s.memoryRev}`,
  );
  const [data, setData] = useState<TrashData | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const now = useNow();
  const canRestore = role === "owner" || role === "member";

  const load = useCallback(async () => {
    try {
      setData(await getTrash());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    const id = setTimeout(() => void load(), 150);
    return () => clearTimeout(id);
  }, [load, pulse]);

  const after = () => {
    store.getState().bumpMemory();
    void load();
  };
  const failure = (e: unknown) => ui.getState().showToast({ lead: errorText(e).replace(" Your change was put back.", ""), tone: "error" });
  const run = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      failure(e);
    } finally {
      setBusy(null);
    }
  };
  /** Undoes the change that archived a project or a memory entry; a conflict asks first (Restore anyway / Keep it archived). */
  const undoArchive = (id: string, groupId: string | null, lead: string, force: boolean) =>
    run(id, async () => {
      if (!groupId) return;
      const r = await undoGroup(groupId, force);
      if (!r.ok) {
        setConflict(id);
        return;
      }
      setConflict(null);
      receipt(lead, r.groupId, after);
      after();
    });

  return (
    <>
      <ViewHeader title="Trash" sub={`Deleted or archived in the last ${data?.days ?? 30} days`} finding={data ? trashFinding(data) : " "} actions={<></>} />
      {failed && !data && <div className={t.empty}>Couldn&apos;t load the Trash. Check your connection and try again.</div>}
      {data && (
        <TrashList
          data={data}
          now={now}
          projects={projects}
          canRestore={canRestore}
          busy={busy}
          conflict={conflict}
          onRestoreTask={(task) =>
            void run(task.id, async () => {
              const r = await restoreTask(task.id);
              receipt(`Restored ${task.ref}`, r.groupId, after);
              void load();
            })
          }
          onRestoreProject={(p, force = false) => void undoArchive(p.id, p.restoreGroupId, `Restored ${p.name}`, force)}
          onRestoreMemory={(m, force = false) => void undoArchive(m.id, m.restoreGroupId, "Memory entry restored", force)}
          onKeepArchived={() => setConflict(null)}
        />
      )}
    </>
  );
}
