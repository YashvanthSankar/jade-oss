/** Line icons from the approved prototype (24px grid, drawn at 14–18px). */
type P = { size?: number };
const base = (size: number, sw: number) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: sw,
  "aria-hidden": true,
});

export const SunIcon = ({ size = 16 }: P) => (
  <svg {...base(size, 1.5)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
  </svg>
);
export const CalendarIcon = ({ size = 16 }: P) => (
  <svg {...base(size, 1.5)}>
    <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
    <path d="M3.5 10h17M8 3v4M16 3v4" />
  </svg>
);
export const InboxIcon = ({ size = 16 }: P) => (
  <svg {...base(size, 1.5)}>
    <path d="M3 13h5l1.5 3h5l1.5-3h5" />
    <path d="M5.5 5h13L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5z" />
  </svg>
);
export const AgentIcon = ({ size = 16 }: P) => (
  <svg {...base(size, 1.5)}>
    <rect x="4" y="5" width="16" height="12" rx="3" />
    <path d="M9 21h6M12 17v4M9 11h.01M15 11h.01" />
  </svg>
);
/** Needs review (Task 24): a card with a check. */
/** Mission control: a pulse line (agents at work). */
export const MissionIcon = ({ size = 16 }: P) => (
  <svg {...base(size, 1.5)}>
    <path d="M3 12h4l2.5-6 5 12 2.5-6h4" />
  </svg>
);
export const ReviewIcon = ({ size = 16 }: P) => (
  <svg {...base(size, 1.5)} strokeLinecap="round" strokeLinejoin="round">
    <rect x="4" y="4" width="16" height="16" rx="3" />
    <path d="m8.5 12.5 2.5 2.5 4.5-5" />
  </svg>
);
export const SearchIcon = ({ size = 14, strokeWidth = 1.8 }: P & { strokeWidth?: number }) => (
  <svg {...base(size, strokeWidth)}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m20 20-4-4" />
  </svg>
);
export const ChevronDown = ({ size = 14 }: P) => (
  <svg {...base(size, 1.6)}>
    <path d="m7 10 5 5 5-5" />
  </svg>
);
export const MoonIcon = ({ size = 16 }: P) => (
  <svg {...base(size, 1.6)}>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
  </svg>
);
export const SunSmallIcon = ({ size = 16 }: P) => (
  <svg {...base(size, 1.6)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1 1M17.4 17.4l1 1M5.6 18.4l1-1M17.4 6.6l1-1" />
  </svg>
);
export const MenuIcon = ({ size = 18 }: P) => (
  <svg {...base(size, 1.6)} strokeLinecap="round">
    <path d="M4 7h16M4 12h16M4 17h16" />
  </svg>
);
export const CloseIcon = ({ size = 16 }: P) => (
  <svg {...base(size, 1.8)}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);
export const SendIcon = ({ size = 14 }: P) => (
  <svg {...base(size, 2)}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </svg>
);
export const LogoutIcon = ({ size = 14 }: P) => (
  <svg {...base(size, 1.6)} strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l-4-4 4-4M6 12h10" />
  </svg>
);
export const AlertIcon = ({ size = 14 }: P) => (
  <svg {...base(size, 1.8)} strokeLinecap="round">
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5v5M12 16h.01" />
  </svg>
);
export const TickIcon = ({ size = 14 }: P) => (
  <svg {...base(size, 2.4)} strokeLinecap="round" strokeLinejoin="round">
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
);
export const StopIcon = ({ size = 12 }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
    <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
  </svg>
);
export const CopyIcon = ({ size = 14 }: P) => (
  <svg {...base(size, 1.6)} strokeLinejoin="round">
    <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
    <path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
  </svg>
);
export const SettingsIcon = ({ size = 14 }: P) => (
  <svg {...base(size, 1.6)} strokeLinecap="round">
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="8" cy="17" r="2" />
  </svg>
);
export const PlusIcon = ({ size = 14 }: P) => (
  <svg {...base(size, 2)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
