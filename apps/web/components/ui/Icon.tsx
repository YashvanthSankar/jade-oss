/**
 * The redesign's line icons (docs/design/redesign-2026-12/mockups/jade.js): a 16 px grid at a 1.5 stroke, drawn in
 * currentColor. One set for the shell, ⌘K and the Ask sheet.
 */
const P = {
  now: <><circle cx="8" cy="8" r="5.75" /><path d="M8 5.1V8l2 1.4" /></>,
  inbox: <><path d="M2.25 9.25 3.9 3.75a1 1 0 0 1 .96-.75h6.28a1 1 0 0 1 .96.75l1.65 5.5v3a1 1 0 0 1-1 1H3.25a1 1 0 0 1-1-1z" /><path d="M2.4 9.25h3.1l.9 1.5h3.2l.9-1.5h3.1" /></>,
  agents: <><rect x="2.25" y="3" width="11.5" height="10" rx="2" /><path d="m5.25 6.5 1.75 1.5-1.75 1.5M8.75 9.75h2" /></>,
  tasks: <><circle cx="8" cy="8" r="5.75" /><path d="m5.75 8.1 1.6 1.6 3-3.2" /></>,
  settings: <><path d="M2.75 4.75h6.5M12.25 4.75h1M2.75 11.25h1M6.75 11.25h6.5" /><circle cx="10.75" cy="4.75" r="1.5" /><circle cx="5.25" cy="11.25" r="1.5" /></>,
  help: <><circle cx="8" cy="8" r="5.75" /><path d="M6.45 6.35a1.65 1.65 0 0 1 3.15.65c0 1.1-1.6 1.3-1.6 2.3" /><path d="M8 11.3v.02" /></>,
  search: <><circle cx="7.25" cy="7.25" r="4.25" /><path d="m10.5 10.5 2.75 2.75" /></>,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  moon: <path d="M12.9 9.7A5.1 5.1 0 1 1 6.3 3.1a4.1 4.1 0 0 0 6.6 6.6z" />,
  sun: <><circle cx="8" cy="8" r="2.6" /><path d="M8 2v1.3M8 12.7V14M2 8h1.3M12.7 8H14M3.75 3.75l.9.9M11.35 11.35l.9.9M3.75 12.25l.9-.9M11.35 4.65l.9-.9" /></>,
  down: <path d="m4.75 6.25 3.25 3.25 3.25-3.25" />,
  right: <path d="m6.25 4.5 3.5 3.5-3.5 3.5" />,
  undo: <><path d="M2.75 4.25v3h3" /><path d="M3 7.1a5 5 0 1 1 .9 3.9" /></>,
  check: <path d="m3.5 8.25 3 3 6-6.5" />,
  x: <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />,
  trash: <path d="M3 4.5h10M6.25 4.5V3.25h3.5V4.5M4.25 4.5l.6 8.1c.04.5.46.9.97.9h4.36c.5 0 .93-.4.97-.9l.6-8.1" />,
  terminal: <path d="m3.5 5 3 3-3 3M8.5 11.5h4" />,
  key: <><circle cx="5.25" cy="10.75" r="2.5" /><path d="m7.1 8.9 5.65-5.65M10.75 5.25l1.5 1.5" /></>,
  sidebar: <><rect x="2.25" y="3" width="11.5" height="10" rx="2" /><path d="M6.25 3v10" /></>,
  menu: <path d="M2.75 4.75h10.5M2.75 8h10.5M2.75 11.25h10.5" />,
  // Ask Jade: a speech bubble with two lines of text (no sparkles, nothing that reads as "done").
  ask: <><path d="M2.75 4.5c0-.97.78-1.75 1.75-1.75h7c.97 0 1.75.78 1.75 1.75v4.75c0 .97-.78 1.75-1.75 1.75H7.4l-2.65 2.25V11h-.25c-.97 0-1.75-.78-1.75-1.75z" /><path d="M5.5 5.9h5M5.5 8.1h3" /></>,
  more: <><circle cx="4" cy="8" r=".75" fill="currentColor" /><circle cx="8" cy="8" r=".75" fill="currentColor" /><circle cx="12" cy="8" r=".75" fill="currentColor" /></>,
  archive: <><rect x="2.25" y="3" width="11.5" height="3" rx="1" /><path d="M3.25 6v6c0 .55.45 1 1 1h7.5c.55 0 1-.45 1-1V6M6.5 9h3" /></>,
  send: <path d="M8 12.75v-9.5M4.25 7 8 3.25 11.75 7" />,
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1.5" />,
  logout: <><path d="M6.25 2.75h-2.5c-.55 0-1 .45-1 1v8.5c0 .55.45 1 1 1h2.5" /><path d="M10.25 5.25 13 8l-2.75 2.75M13 8H6.5" /></>,
  board: <><rect x="2.25" y="3" width="3.5" height="10" rx="1" /><rect x="7.25" y="3" width="3.5" height="7" rx="1" /><rect x="12.25" y="3" width="1.5" height="4.5" rx=".75" /></>,
  list: <path d="M2.75 4.25h10.5M2.75 8h10.5M2.75 11.75h10.5" />,
  folder: <path d="M2.25 4.6c0-.75.6-1.35 1.35-1.35h2.4c.38 0 .74.16 1 .44l.86.94h4.54c.75 0 1.35.6 1.35 1.35v5.92c0 .75-.6 1.35-1.35 1.35H3.6c-.75 0-1.35-.6-1.35-1.35z" />,
  left: <path d="M12.5 8h-9M6.5 5l-3 3 3 3" />,
  back: <path d="m9.75 4.5-3.5 3.5 3.5 3.5" />,
  up: <path d="m4.75 9.75 3.25-3.25 3.25 3.25" />,
  pause: <path d="M6 4.25v7.5M10 4.25v7.5" />,
  play: <path d="M5.5 4.1v7.8L11.6 8z" />,
  takeback: <><path d="M6.25 4.25 3.5 7l2.75 2.75" /><path d="M3.75 7h5.5a3.25 3.25 0 0 1 0 6.5H7.5" /></>,
  handoff: <path d="M3 8h9.25M9.5 5l3 3-3 3" />,
  copy: <><rect x="5.25" y="5.25" width="8.25" height="8.25" rx="1.5" /><path d="M10.75 5.25V3.75c0-.83-.67-1.5-1.5-1.5h-5.5c-.83 0-1.5.67-1.5 1.5v5.5c0 .83.67 1.5 1.5 1.5h1.5" /></>,
  bookmark: <path d="M4.75 2.75h6.5v10.5L8 10.9l-3.25 2.35z" />,
  memory: <><path d="M3 3.25h7.25c1.1 0 2 .9 2 2v7.5H5c-1.1 0-2-.9-2-2z" /><path d="M3 10.75c0-1.1.9-2 2-2h7.25" /></>,
  reply: <><path d="M6.25 4.25 3 7.5l3.25 3.25" /><path d="M3.25 7.5H9.5a3.5 3.5 0 0 1 3.5 3.5v.75" /></>,
  ext: <path d="M9.5 2.75h3.75V6.5M13.25 2.75 7.5 8.5M11.5 9.5v3c0 .55-.45 1-1 1h-6c-.55 0-1-.45-1-1v-6c0-.55.45-1 1-1h3" />,
  branch: <><circle cx="5" cy="3.75" r="1.5" /><circle cx="5" cy="12.25" r="1.5" /><circle cx="11" cy="5.75" r="1.5" /><path d="M5 5.25v5.5M11 7.25c0 2.25-2.5 2.75-6 3.5" /></>,
  dot: <circle cx="8" cy="8" r="2" />,
  person: <><circle cx="8" cy="5.75" r="2.5" /><path d="M3.25 13.25c.55-2.3 2.4-3.75 4.75-3.75s4.2 1.45 4.75 3.75" /></>,
  palette: <><circle cx="8" cy="8" r="5.75" /><path d="M8 2.25v11.5" /></>,
  webhook: <><circle cx="8" cy="4.5" r="1.75" /><circle cx="4" cy="11.25" r="1.75" /><circle cx="12" cy="11.25" r="1.75" /><path d="M7.1 6 5 9.75M8.9 6 11 9.75M5.75 11.25h4.5" /></>,
  card: <><rect x="2.25" y="3.5" width="11.5" height="9" rx="1.5" /><path d="M2.25 6.5h11.5M4.75 10h2" /></>,
  people: <><circle cx="6" cy="6" r="2.25" /><path d="M2.25 13c.45-2 1.9-3.25 3.75-3.25S9.3 11 9.75 13" /><path d="M10.25 3.9a2.25 2.25 0 0 1 0 4.2M11.5 9.9c1.1.4 1.95 1.4 2.25 3.1" /></>,
  shield: <path d="M8 2.25 3.25 4v3.6c0 2.9 2 5 4.75 6.15 2.75-1.15 4.75-3.25 4.75-6.15V4z" />,
} as const;

export type IconName = keyof typeof P;

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {P[name]}
    </svg>
  );
}
