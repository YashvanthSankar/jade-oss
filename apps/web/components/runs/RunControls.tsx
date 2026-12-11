"use client";

import { useMemo, useState } from "react";
import type { RunView, UndoConflict } from "@/lib/api";
import { clearFlag, handOff, pause, resume, takeBack, undoWholeRun } from "@/lib/runCommands";
import { useJade } from "@/lib/store";
import { ui } from "@/lib/ui";
import { ConfirmDialog, MenuButton, MenuHead, MenuItem, MenuSep } from "../ui/Menu";
import u from "../ui/ui.module.css";

/**
 * What a person does to an agent run, from a row's ⋯ menu or the run page (redesign Tasks 4 and 6): Pause or Resume,
 * Take back, Hand off to another agent that can work in the task's project, Clear the loop flag, and Undo run (with a
 * confirm, and a second ask when something it changed was changed again since). Viewers see none of it.
 */

/** Agents a run can be handed to: every assignable key that reaches the task's project, except its own. */
export function useHandoffTargets(run: RunView) {
  const assignable = useJade((s) => s.assignable);
  const tasks = useJade((s) => s.tasks);
  const projectId = tasks[run.task.id]?.projectId ?? run.task.projectId;
  return useMemo(() => assignable.filter((a) => a.keyId !== run.agent.keyId && a.projectIds.includes(projectId)), [assignable, run.agent.keyId, projectId]);
}

export const canControlRuns = (role: string | null) => role === "owner" || role === "member";

/** The short initials an agent's square avatar shows: "Claude · orbit-app" → "CL", "Codex" → "CO". */
export function agentInitials(name: string): string {
  const head = name.split(/[·@/]/)[0]!.trim();
  const words = head.split(/\s+/).filter(Boolean);
  const s = words.length > 1 ? `${words[0]![0]}${words[1]![0]}` : head.slice(0, 2);
  return s.toUpperCase();
}

export function AgentAvatar({ name }: { name: string }) {
  return (
    <span className={u.agentAv} aria-hidden>
      {agentInitials(name)}
    </span>
  );
}

/** The Undo run confirm, with the conflict step (keep current, or restore anyway). */
export function UndoRunDialog({ run, onClose }: { run: RunView; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [conflicts, setConflicts] = useState<UndoConflict[] | null>(null);
  const go = async (force: boolean) => {
    setBusy(true);
    const res = await undoWholeRun(run, force);
    setBusy(false);
    if (res && !res.ok) setConflicts(res.conflicts);
    else if (res) onClose();
  };
  if (conflicts) {
    const fields = [...new Set(conflicts.map((c) => c.field))].join(", ");
    return (
      <ConfirmDialog title="Changed again since" confirm={busy ? "Restoring…" : "Restore anyway"} cancel="Keep current" danger busy={busy} onConfirm={() => void go(true)} onCancel={onClose}>
        {conflicts.length === 1 ? "One thing this run changed was" : `${conflicts.length} things this run changed were`} changed again since ({fields}). Restoring puts this
        run&apos;s before-values back over them.
      </ConfirmDialog>
    );
  }
  return (
    <ConfirmDialog title="Undo this run?" confirm={busy ? "Undoing…" : "Undo run"} danger busy={busy} onConfirm={() => void go(false)} onCancel={onClose}>
      Jade puts <span className="mono">{run.task.ref}</span> back the way it was before {run.agent.name} claimed it: the claim, statuses, edits, new tasks, notes and memory.
      {run.branch ? (
        <>
          {" "}
          Commits on <span className="mono">{run.branch}</span> stay in git; Jade never touches your repo.
        </>
      ) : (
        " Code and commits are not touched."
      )}
    </ConfirmDialog>
  );
}

/** A run's ⋯ menu. `extra` adds items on top (the run page's Open task). */
export function RunMenu({ run, label, up, onOpenTask, keys }: { run: RunView; label?: string; up?: boolean; onOpenTask?: () => void; /** Show the run page's key hints. */ keys?: boolean }) {
  const role = useJade((s) => s.role);
  const targets = useHandoffTargets(run);
  const [undo, setUndo] = useState(false);
  if (!canControlRuns(role)) return null;
  const live = run.state !== "ended";
  return (
    <>
      <MenuButton label={label ?? `Actions for ${run.task.ref}`} className={u.moreBtn} up={up}>
        {(close) => (
          <>
            {live && run.loopFlag && (
              <MenuItem icon="check" close={close} onSelect={() => void clearFlag(run)} right="not stuck">
                Clear loop flag
              </MenuItem>
            )}
            {live &&
              (run.state === "paused" ? (
                <MenuItem icon="play" close={close} onSelect={() => void resume(run)} right={keys ? "P" : undefined}>
                  Resume
                </MenuItem>
              ) : (
                <MenuItem icon="pause" close={close} onSelect={() => void pause(run)} right={keys ? "P" : undefined}>
                  Pause
                </MenuItem>
              ))}
            {live && (
              <MenuItem icon="takeback" close={close} onSelect={() => void takeBack(run)} right={keys ? "T" : undefined}>
                Take back
              </MenuItem>
            )}
            {live && (
              <>
                <MenuSep />
                <MenuHead>Hand off to</MenuHead>
                {targets.length === 0 ? (
                  <MenuItem close={close} disabled onSelect={() => {}}>
                    No other agent can work here
                  </MenuItem>
                ) : (
                  targets.map((t) => (
                    <MenuItem key={t.keyId} icon={<AgentAvatar name={t.name} />} close={close} onSelect={() => void handOff(run, t.keyId, t.name)}>
                      {t.name}
                    </MenuItem>
                  ))
                )}
              </>
            )}
            <MenuSep />
            {onOpenTask && (
              <MenuItem icon="ext" close={close} onSelect={onOpenTask}>
                Open {run.task.ref}
              </MenuItem>
            )}
            <MenuItem
              icon="copy"
              close={close}
              onSelect={() =>
                void navigator.clipboard
                  .writeText(run.id)
                  .then(() => ui.getState().showToast({ lead: "Copied the run ID" }))
                  .catch(() => {})
              }
            >
              Copy run ID
            </MenuItem>
            <MenuSep />
            <MenuItem icon="undo" danger close={close} onSelect={() => setUndo(true)}>
              Undo run…
            </MenuItem>
          </>
        )}
      </MenuButton>
      {undo && <UndoRunDialog run={run} onClose={() => setUndo(false)} />}
    </>
  );
}
