"use client";

import {
  closestCenter,
  closestCorners,
  defaultDropAnimationSideEffects,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type DropAnimation,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Task } from "@jade/core";
import { useReducedMotion } from "motion/react";
import { createContext, memo, useContext, useMemo, useRef, useState } from "react";
import { actions } from "@/lib/actions";
import { ALL_COLUMNS, boardColumns, DONE_CAP, MAIN_COLUMNS, planDrop, type BoardScope, type ColumnId } from "@/lib/board";
import { dayMonth, dueInfo, hhmm, localIsoDate, projectColor } from "@/lib/derive";
import { STATUS_LABEL } from "@/lib/labels";
import { springEasing, SPRINGS } from "@/lib/motion";
import { useJade } from "@/lib/store";
import { ui, useUi } from "@/lib/ui";
import { PriorityIcon, StatusIcon } from "./TaskIcons";
import { useRowFacts } from "./TaskList";
import { Avatar, type RowProps } from "./TaskRow";
import b from "./board.module.css";
import s from "./tasks.module.css";

type Layout = Record<ColumnId, string[]>;
const COL = "col:";
const LABEL: Record<ColumnId, string> = { backlog: "Backlog", todo: "To do", in_progress: "In progress", blocked: "Blocked", done: "Done" };

/** Cards make way and settle on the ui spring (Ruling 39). */
const SETTLE = springEasing(SPRINGS.ui);
/**
 * The drop: the lifted card flies to its place on the spring while it untilts and its shadow fades
 * (the `settle` class on the overlay). The card's new place is already in the list (optimistic).
 */
const DROP: DropAnimation = {
  duration: SETTLE.duration,
  easing: SETTLE.easing,
  sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: "0" } }, className: { dragOverlay: b.settle ?? "" } }),
};

/** True while a card is being dragged: Enter then drops instead of opening the drawer. */
const DraggingContext = createContext(false);

/**
 * The Board (Ruling 32). Drag with the mouse, a long press on touch, or the keyboard (Space to pick up,
 * arrows to move, Space to drop, Esc to cancel). A drop is one optimistic op with an Undo toast.
 */
export function Board({ tasks, scope, today, now }: { tasks: Task[]; scope: BoardScope; today: string; now: Date }) {
  const added = useUi((u) => u.added);
  const columns = useMemo(() => boardColumns(tasks, scope, now, new Set(Object.keys(added))), [tasks, scope, now, added]);
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const [showBacklog, setShowBacklog] = useState(false);
  const [showAll, setShowAll] = useState<Partial<Record<ColumnId, boolean>>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [preview, setPreview] = useState<Layout | null>(null);
  const facts = useRowFacts(now);
  const reduced = useReducedMotion() ?? false;

  const visible = showBacklog ? ALL_COLUMNS : MAIN_COLUMNS;
  const base = useMemo(() => {
    const out = {} as Layout;
    for (const c of ALL_COLUMNS) {
      const list = columns[c];
      const capped = (c === "done" || c === "backlog") && !showAll[c] ? capClosed(list) : list;
      out[c] = capped.map((t) => t.id);
    }
    return out;
  }, [columns, showAll]);
  const layout = preview ?? base;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  /**
   * The pointer picks the card it is over; over a column's empty space, the nearest card in that
   * column (or the column itself when it is empty). The keyboard (no pointer) uses closest corners.
   */
  const collide: CollisionDetection = (args) => {
    if (!args.pointerCoordinates) return closestCorners(args);
    const hits = pointerWithin(args);
    if (!hits.length) return closestCorners(args);
    const card = hits.find((h) => !String(h.id).startsWith(COL));
    if (card) return [card];
    const col = String(hits[0]!.id).slice(COL.length) as ColumnId;
    const ids = new Set(layoutRef.current[col] ?? []);
    const inside = args.droppableContainers.filter((c) => ids.has(String(c.id)));
    if (inside.length) {
      const near = closestCenter({ ...args, droppableContainers: inside });
      if (near.length) return near;
    }
    return hits;
  };

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      // Enter opens a card; Space picks it up and drops it.
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
    }),
  );

  const colOf = (id: UniqueIdentifier, l: Layout = layout): ColumnId | null => {
    const k = String(id);
    if (k.startsWith(COL)) return k.slice(COL.length) as ColumnId;
    return ALL_COLUMNS.find((c) => l[c].includes(k)) ?? null;
  };
  const refOf = (id: UniqueIdentifier) => byId.get(String(id))?.ref ?? "The card";

  function onDragStart(e: DragStartEvent) {
    setActiveId(String(e.active.id));
    setPreview(base);
    ui.getState().setDragging(true);
  }

  /** Clears the drag flag after this event has finished bubbling, so its Esc can't close anything else. */
  const endDrag = () => setTimeout(() => ui.getState().setDragging(false), 0);

  function onDragOver({ active, over }: DragOverEvent) {
    if (!over) return;
    setPreview((p) => {
      const l = p ?? base;
      const from = colOf(active.id, l);
      const to = colOf(over.id, l);
      if (!from || !to || from === to) return l;
      const id = String(active.id);
      const target = l[to];
      let at = target.length;
      if (!String(over.id).startsWith(COL)) {
        at = target.indexOf(String(over.id));
        const r = active.rect.current.translated;
        if (r && r.top > over.rect.top + over.rect.height / 2) at++;
      }
      return { ...l, [from]: l[from].filter((x) => x !== id), [to]: [...target.slice(0, at), id, ...target.slice(at)] };
    });
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    const l = preview ?? base;
    setActiveId(null);
    setPreview(null);
    endDrag();
    const id = String(active.id);
    const task = byId.get(id);
    const col = colOf(id, l);
    if (!task || !col || !over) return;
    let items = l[col];
    const overId = String(over.id);
    if (overId !== id && !overId.startsWith(COL) && items.includes(overId)) items = arrayMove(items, items.indexOf(id), items.indexOf(overId));
    const status = col;
    const rest = items.filter((x) => x !== id).map((x) => byId.get(x)!).filter(Boolean);
    // Where it lands among the column's own-status cards (cancelled ones under Backlog don't count).
    const index = items.slice(0, items.indexOf(id)).filter((x) => byId.get(x)?.status === status).length;
    const from = colOf(id, base);
    const sameSpot = from === col && base[col].indexOf(id) === items.indexOf(id);
    // The renumber may touch any task in the projects involved, not only the cards on screen.
    const plan = planDrop(task, col, rest, index, { universe: tasks, sameSpot });
    if (plan) void actions.drop(plan);
  }

  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${refOf(active.id)}. Use the arrow keys to move it, Space to drop it, Escape to cancel.`,
    onDragOver: ({ active, over }) => (over ? `${refOf(active.id)} is over ${LABEL[colOf(over.id) ?? "todo"]}.` : `${refOf(active.id)} is not over a column.`),
    onDragEnd: ({ active, over }) => (over ? `Dropped ${refOf(active.id)} in ${LABEL[colOf(over.id) ?? "todo"]}.` : `${refOf(active.id)} was put back.`),
    onDragCancel: ({ active }) => `Cancelled. ${refOf(active.id)} is back where it was.`,
  };

  const backlogCount = columns.backlog.length;
  const active = activeId ? byId.get(activeId) : undefined;
  const overCol = activeId ? colOf(activeId) : null;

  return (
    <DraggingContext.Provider value={activeId !== null}>
      {(backlogCount > 0 || showBacklog) && (
        <div className={b.bar}>
          <button className={b.toggle} aria-pressed={showBacklog} onClick={() => setShowBacklog((v) => !v)}>
            {showBacklog ? "Hide backlog" : "Backlog"}
            <span className={b.n}>{backlogCount}</span>
          </button>
        </div>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={collide}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          setActiveId(null);
          setPreview(null);
          endDrag();
        }}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable: "To move a card, press Space, then use the arrow keys. Press Space again to drop it, or Escape to cancel. Press Enter to open it.",
          },
        }}
      >
        <div className={`${b.board} ${showBacklog ? b.five : ""}`} data-testid="board">
          {visible.map((c) => {
            const all = columns[c];
            const ids = layout[c];
            const hidden = (c === "done" || c === "backlog") && !showAll[c] ? all.length - capClosed(all).length : 0;
            return (
              <Column key={c} id={c} count={c === overCol && preview ? ids.length : all.length} over={c === overCol && !!preview} ids={ids}>
                {ids.map((id) => {
                  const t = byId.get(id);
                  if (!t) return null;
                  const { key, ...f } = facts(t);
                  return <SortableCard key={key} task={t} today={today} col={c} {...f} />;
                })}
                {hidden > 0 && (
                  <button className={b.more} onClick={() => setShowAll((v) => ({ ...v, [c]: true }))}>
                    Show all {all.length}
                  </button>
                )}
              </Column>
            );
          })}
        </div>
        <DragOverlay dropAnimation={reduced ? null : DROP}>
          {active ? <OverlayCard task={active} today={today} facts={facts} /> : null}
        </DragOverlay>
      </DndContext>
    </DraggingContext.Provider>
  );
}

function OverlayCard({ task, today, facts }: { task: Task; today: string; facts: ReturnType<typeof useRowFacts> }) {
  const { key: _key, ...f } = facts(task);
  void _key;
  // Lifted: it rises with a slight tilt and a deeper shadow (board.module.css .lift).
  return (
    <div className={b.lift}>
      <CardBody task={task} today={today} lifted {...f} />
    </div>
  );
}

/** Done (and cancelled under Backlog) show the newest 20 until "Show all". */
function capClosed(list: Task[]): Task[] {
  const closed = list.filter((t) => t.status === "done" || t.status === "cancelled");
  if (closed.length <= DONE_CAP) return list;
  const keep = new Set(closed.slice(0, DONE_CAP).map((t) => t.id));
  return list.filter((t) => (t.status !== "done" && t.status !== "cancelled") || keep.has(t.id));
}

function Column({ id, count, over, ids, children }: { id: ColumnId; count: number; over: boolean; ids: string[]; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: COL + id });
  return (
    <section ref={setNodeRef} className={`${b.col} ${over || isOver ? b.over : ""}`} aria-label={LABEL[id]} data-col={id}>
      <div className={b.colh}>
        <StatusIcon status={id} />
        {LABEL[id]}
        <span className={b.c}>{count}</span>
      </div>
      <SortableContext id={id} items={ids} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
      {ids.length === 0 && <div className={b.empty}>Nothing {LABEL[id].toLowerCase()}</div>}
    </section>
  );
}

/** When a done card was finished: the time if today, else the day. */
const doneAt = (iso: string, today: string) => (localIsoDate(new Date(iso)) === today ? hhmm(iso) : dayMonth(new Date(iso)));

type CardProps = Omit<RowProps, "onToday" | "readOnly" | "ticking" | "arrive"> & { arrive?: boolean };

const SortableCard = memo(function SortableCard(props: CardProps & { col: ColumnId }) {
  const dragging = useContext(DraggingContext);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.task.id,
    data: { col: props.col },
    transition: { duration: SETTLE.duration, easing: SETTLE.easing },
  });
  const t = props.task;
  const open = () => ui.getState().openDrawer(t.id);
  return (
    <CardBody
      {...props}
      ref={setNodeRef}
      dragging={isDragging}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      a11y={{
        ...attributes,
        ...listeners,
        "aria-label": `${t.ref} ${t.title}. ${STATUS_LABEL[t.status]}.`,
        onClick: () => {
          if (!dragging) open();
        },
        onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
          listeners?.onKeyDown?.(e);
          if (!dragging && !e.defaultPrevented && e.key === "Enter") {
            e.preventDefault();
            open();
          }
        },
      }}
    />
  );
});

function CardBody({
  task: t,
  today,
  liveAgent,
  workingAgent,
  assignee,
  selected,
  arrive,
  dragging,
  lifted,
  style,
  a11y,
  ref,
}: CardProps & {
  dragging?: boolean;
  lifted?: boolean;
  style?: React.CSSProperties;
  a11y?: React.HTMLAttributes<HTMLDivElement>;
  ref?: (el: HTMLElement | null) => void;
}) {
  const project = useJade((st) => st.projects[t.projectId]);
  const done = t.status === "done";
  const closed = done || t.status === "cancelled";
  const due = dueInfo(t.due, today);
  const label = t.labels[0];
  return (
    <div
      ref={ref}
      style={style}
      className={`${b.card} ${closed ? b.done : ""} ${dragging ? b.dragging : ""} ${lifted ? b.lifted : ""} ${selected ? b.sel : ""} ${arrive ? b.arrive : ""}`}
      data-testid={lifted ? "board-card-lifted" : "board-card"}
      data-ref={t.ref}
      aria-hidden={lifted || undefined}
      {...a11y}
    >
      <div className={b.top}>
        <span className="dot" style={{ background: projectColor(project?.color ?? "#8a8984") }} />
        <span className="mono">{t.ref}</span>
        <span className={b.pri}>
          <PriorityIcon priority={t.priority} />
        </span>
      </div>
      <div className={b.t}>{t.title}</div>
      <div className={b.bot}>
        {(workingAgent || liveAgent) && !closed ? (
          <span className={s.working} data-testid="agent-marker" title={workingAgent ? `${workingAgent} is working` : `${liveAgent} is editing`}>
            <span className="live" />
            {workingAgent ? "Working" : "Editing"}
          </span>
        ) : (
          label && <span className={s.lab}>{label}</span>
        )}
        <span className={`${s.due} ${b.due} ${closed ? s.none : due.tone ? s[due.tone] : ""}`}>{done ? doneAt(t.updatedAt, today) : closed ? "" : due.text}</span>
        <Avatar who={assignee} />
      </div>
    </div>
  );
}
