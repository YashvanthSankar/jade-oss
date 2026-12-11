"use client";

import type { Project } from "@jade/core";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { errorText } from "@/lib/actions";
import { archiveProject, listProjects, undoGroup } from "@/lib/api";
import { ESC_RANK, useEscapeLayer } from "@/lib/escape";
import { store, useJade } from "@/lib/store";
import { ui } from "@/lib/ui";
import { Icon } from "./ui/Icon";
import m from "./projectMenu.module.css";

/** Puts the server's project list into the store (after an Undo brings an archived project back). */
async function reloadProjects() {
  try {
    store.getState().putProjects((await listProjects()).projects);
  } catch {
    // the live feed brings it anyway
  }
}

/**
 * Archives a project: it leaves the sidebar and waits in the Trash with its tasks (30 days). Then Now, and a toast
 * whose Undo is the Trash's own restore (the Undo of the change that archived it).
 */
export async function archiveProjectFlow(project: Pick<Project, "id" | "name">, go: (href: string) => void): Promise<boolean> {
  try {
    const r = await archiveProject(project.id);
    store.getState().putProjects(r.results.filter((x): x is Project => "key" in x && "archivedAt" in x));
    go("/now");
    ui.getState().showToast({
      lead: `Archived ${project.name}.`,
      tail: " It's in the Trash.",
      actions: [
        {
          label: "Undo",
          run: () =>
            void undoGroup(r.groupId, true)
              .then(async () => {
                await reloadProjects();
                ui.getState().showToast({ lead: `Restored ${project.name}` });
              })
              .catch((e) => ui.getState().showToast({ lead: errorText(e), tone: "error" })),
        },
      ],
    });
    return true;
  } catch (e) {
    ui.getState().showToast({ lead: errorText(e).replace(" Your change was put back.", ""), tone: "error" });
    return false;
  }
}

/** A project's ⋯ menu (owners and members): Archive project… with a confirm. Hidden for viewers. */
export function ProjectMenu({ project }: { project: Project }) {
  const role = useJade((s) => s.role);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEscapeLayer(open, ESC_RANK.menu, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  if (role !== "owner" && role !== "member") return null;

  return (
    <div className={m.wrap} ref={wrap}>
      <button ref={trigger} type="button" className={m.more} aria-label={`More for ${project.name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="more" />
      </button>
      {open && (
        <div className={m.menu} role="menu" aria-label={`${project.name} actions`}>
          <button
            type="button"
            role="menuitem"
            className={`${m.item} ${m.danger}`}
            autoFocus
            onClick={() => {
              setOpen(false);
              setConfirm(true);
            }}
          >
            <Icon name="archive" />
            Archive project…
          </button>
        </div>
      )}
      {confirm && (
        <ArchiveDialog
          project={project}
          onClose={() => {
            setConfirm(false);
            trigger.current?.focus({ preventScroll: true });
          }}
          onArchive={async () => {
            const ok = await archiveProjectFlow(project, (href) => router.push(href));
            if (ok) setConfirm(false);
            return ok;
          }}
        />
      )}
    </div>
  );
}

/** "Archive Orbit?": Cancel, or Archive (danger). Esc and the scrim cancel; focus stays inside. */
function ArchiveDialog({ project, onClose, onArchive }: { project: Project; onClose: () => void; onArchive: () => Promise<boolean> }) {
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEscapeLayer(true, ESC_RANK.dialog, onClose);
  useEffect(() => {
    box.current?.querySelector<HTMLButtonElement>("[data-primary]")?.focus();
  }, []);
  return (
    <div
      className={m.scrim}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={box}
        className={m.dlg}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="archive-title"
        aria-describedby="archive-body"
        onKeyDown={(e) => {
          if (e.key !== "Tab") return;
          const items = [...(box.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? [])];
          const first = items[0];
          const last = items[items.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }}
      >
        <h3 id="archive-title">Archive {project.name}?</h3>
        <p id="archive-body">It moves to Trash with its tasks. You can restore it from Trash.</p>
        <div className={m.foot}>
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${m.dangerBtn}`}
            data-primary
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              if (!(await onArchive())) setBusy(false);
            }}
          >
            {busy ? "Archiving…" : "Archive"}
          </button>
        </div>
      </div>
    </div>
  );
}
