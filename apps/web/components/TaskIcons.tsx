import type { Priority, Status } from "@jade/core";
import { PRIORITY_LABEL } from "@/lib/labels";

export { PRIORITY_LABEL, STATUS_LABEL } from "@/lib/labels";

/** Status circles, from the prototype (backlog and cancelled drawn in the same language). */
export function StatusIcon({ status, size = 16 }: { status: Status; size?: number }) {
  const p = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": true as const };
  switch (status) {
    case "in_progress":
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--muted)" strokeWidth="1.5" />
          <path d="M8 3.6a4.4 4.4 0 0 1 0 8.8z" fill="var(--muted)" />
        </svg>
      );
    case "blocked":
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--negative)" strokeWidth="1.5" />
          <path d="M5.2 8h5.6" stroke="var(--negative)" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "done":
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="7" fill="var(--ink-3)" />
          <path d="M5 8.2l2 2 4-4.2" stroke="var(--surface)" strokeWidth="1.7" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "backlog":
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.2 2.2" />
        </svg>
      );
    case "cancelled":
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--faint)" strokeWidth="1.5" />
          <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" stroke="var(--faint)" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    default:
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
  }
}


/** Priority bars (urgent is the red square), from the prototype. */
export function PriorityIcon({ priority, size = 16 }: { priority: Priority; size?: number }) {
  const p = { width: size, height: size, viewBox: "0 0 16 16", role: "img" as const };
  if (priority === 4)
    return (
      <svg {...p} aria-label="Urgent">
        <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="var(--negative)" />
        <path d="M8 4.5v4.5" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="8" cy="11.4" r="1" fill="#fff" />
      </svg>
    );
  if (priority === 0)
    return (
      <svg {...p} aria-label="No priority">
        <path d="M3 8h2M7 8h2M11 8h2" stroke="var(--faint)" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  return (
    <svg {...p} aria-label={`${PRIORITY_LABEL[priority]} priority`}>
      {[0, 1, 2].map((i) => (
        <rect key={i} x={2 + i * 4.5} y={10 - i * 3} width="3" height={4 + i * 3} rx="1" fill={i < priority ? "currentColor" : "var(--rule)"} />
      ))}
    </svg>
  );
}


export const QuickAddIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 8.5v7M8.5 12h7" />
  </svg>
);
export const PlusIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
export const ChevronRight = ({ size = 12 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <path d="m9 6 6 6-6 6" />
  </svg>
);
export const SmallCalendar = ({ size = 12 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
    <path d="M3.5 10h17M8 3v4M16 3v4" />
  </svg>
);
export const TrashIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4.5 7h15M10 11v6M14 11v6M6.5 7l.8 11.2A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.8L17.5 7M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2" />
  </svg>
);
export const LinkIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </svg>
);
