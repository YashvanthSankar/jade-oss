import type { Project } from "@jade/core";
import type { TrashData } from "@/lib/api";
import { projectColor } from "@/lib/derive";
import { KIND_ONE } from "@/lib/memory";
import { dayAgo, daysLeft, leftLabel } from "@/lib/trash";
import t from "./trash.module.css";

type TrashProject = TrashData["projects"][number];
type TrashMemory = TrashData["memory"][number];

/**
 * The Trash's groups (Task 28), drawn from data alone so every role's view can be rendered and tested: tasks with the
 * days they have left, archived projects and archived memory. Restore buttons only for people who may write; a
 * project or memory entry someone changed since it was archived asks before it is put back.
 */
export function TrashList({
  data,
  now,
  projects,
  canRestore,
  busy,
  conflict,
  onRestoreTask,
  onRestoreProject,
  onRestoreMemory,
  onKeepArchived,
}: {
  data: TrashData;
  now: number;
  projects: Record<string, Pick<Project, "name" | "color">>;
  canRestore: boolean;
  busy: string | null;
  /** The id of a project or memory entry whose restore met a conflict. */
  conflict: string | null;
  onRestoreTask: (task: TrashData["tasks"][number]) => void;
  onRestoreProject: (p: TrashProject, force?: boolean) => void;
  onRestoreMemory: (m: TrashMemory, force?: boolean) => void;
  onKeepArchived: () => void;
}) {
  const dot = (projectId: string) => <span className="dot" style={{ background: projectColor(projects[projectId]?.color ?? "#8a8984") }} />;
  const projectName = (projectId: string, fallback?: string) => projects[projectId]?.name ?? fallback ?? "A project";
  const restoreBtn = (id: string, label: string, onClick: () => void) =>
    canRestore ? (
      <button type="button" className={`btn ${t.restore}`} onClick={onClick} disabled={busy !== null} aria-label={`Restore ${label}`}>
        {busy === id ? "Restoring…" : "Restore"}
      </button>
    ) : (
      <span className={t.ro} />
    );
  const conflictBar = (id: string, what: string, again: () => void) =>
    conflict === id &&
    canRestore && (
      <div className={t.conflict} role="alert">
        <span>Someone changed this {what} since it was archived.</span>
        <button type="button" className="btn" onClick={again} disabled={busy !== null}>
          Restore anyway
        </button>
        <button type="button" className="btn" onClick={onKeepArchived}>
          Keep it archived
        </button>
      </div>
    );

  const empty = !data.tasks.length && !data.projects.length && !data.memory.length;
  if (empty) {
    return (
      <div className={t.empty}>
        <b>The Trash is empty.</b> Deleted tasks wait here for 30 days. Archived projects and memory entries show here for 30 days too.
      </div>
    );
  }
  return (
    <>
      {data.tasks.length > 0 && (
        <section aria-labelledby="trash-tasks">
          <div className={t.grp}>
            <span id="trash-tasks">Tasks</span>
            <span className={t.c}>{data.tasks.length}</span>
            <span className={t.note}>Emptied after {data.days} days</span>
          </div>
          <div className={t.rows}>
            {data.tasks.map((task) => {
              const left = task.deletedAt ? daysLeft(task.deletedAt, now, data.days) : data.days;
              return (
                <div key={task.id} className={t.row} data-testid="trash-task" data-ref={task.ref}>
                  <div className={t.main}>
                    <div className={t.title}>
                      <span className={t.ref}>{task.ref}</span>
                      <span className={t.t}>{task.title}</span>
                    </div>
                    <div className={t.meta}>
                      <span className={t.p}>
                        {dot(task.projectId)}
                        {projectName(task.projectId)}
                      </span>
                      {task.deletedAt && <span>Deleted {dayAgo(task.deletedAt, now)}</span>}
                    </div>
                  </div>
                  <span className={`${t.left} ${left <= 3 ? t.soon : ""}`}>{leftLabel(left)}</span>
                  {restoreBtn(task.id, task.ref, () => onRestoreTask(task))}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {data.projects.length > 0 && (
        <section aria-labelledby="trash-projects">
          <div className={t.grp}>
            <span id="trash-projects">Projects</span>
            <span className={t.c}>{data.projects.length}</span>
            <span className={t.note}>Archived, never emptied</span>
          </div>
          <div className={t.rows}>
            {data.projects.map((p) => (
              <div key={p.id} className={t.row} data-testid="trash-project" data-key={p.key}>
                <div className={t.main}>
                  <div className={t.title}>
                    <span className="dot" style={{ background: projectColor(p.color) }} />
                    <span className={t.t}>{p.name}</span>
                    <span className={t.ref}>{p.key}</span>
                  </div>
                  <div className={t.meta}>{p.archivedAt && <span>Archived {dayAgo(p.archivedAt, now)}</span>}</div>
                </div>
                <span className={t.left} />
                {p.restoreGroupId ? restoreBtn(p.id, p.name, () => onRestoreProject(p)) : <span className={t.ro} />}
                {conflictBar(p.id, "project", () => onRestoreProject(p, true))}
              </div>
            ))}
          </div>
        </section>
      )}

      {data.memory.length > 0 && (
        <section aria-labelledby="trash-memory">
          <div className={t.grp}>
            <span id="trash-memory">Memory</span>
            <span className={t.c}>{data.memory.length}</span>
            <span className={t.note}>Archived, never emptied</span>
          </div>
          <div className={t.rows}>
            {data.memory.map((m) => (
              <div key={m.id} className={t.row} data-testid="trash-memory">
                <div className={t.main}>
                  <div className={t.text}>{m.text}</div>
                  <div className={t.meta}>
                    <span>{KIND_ONE[m.kind]}</span>
                    <span className={t.p}>
                      {dot(m.projectId)}
                      {projectName(m.projectId, m.project.name)}
                    </span>
                    <span>Archived {dayAgo(m.archivedAt, now)}</span>
                    {m.statusReason && <span>“{m.statusReason}”</span>}
                  </div>
                </div>
                <span className={t.left} />
                {m.restoreGroupId ? restoreBtn(m.id, "memory entry", () => onRestoreMemory(m)) : <span className={t.ro} />}
                {conflictBar(m.id, "entry", () => onRestoreMemory(m, true))}
              </div>
            ))}
          </div>
        </section>
      )}

      <p className={t.foot}>
        {canRestore
          ? "Restore puts it back as it was before, with a receipt you can undo. Tasks are emptied for good after 30 days; archived projects and memory are kept."
          : "Viewers can look at the Trash. An owner or member can restore."}
      </p>
    </>
  );
}
