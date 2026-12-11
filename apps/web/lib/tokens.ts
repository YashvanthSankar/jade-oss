/**
 * The design tokens (redesign 2026-12, docs/design/redesign-2026-12/mockups/jade.css), as data: the same values as the
 * CSS variables in app/globals.css (a test keeps the two in step), for tests and for the static site.
 *
 * Two text tokens were moved to reach 4.5:1 on every background (Task 1): light `ink-3` #857f75 → #746e64 (it was
 * 3.55:1 on the ground) and dark `ink-3` #7d776e → #8b857c (3.72:1 on raised). Each is the smallest even step that
 * passes; everything else is exactly as in NOTES.md.
 */

const shared = {
  "r-ctl": "6px",
  "r-card": "10px",
  "r-overlay": "12px",
  ease: "cubic-bezier(.2,.8,.2,1)",
  "t-fast": "120ms",
  "t-menu": "160ms",
  "t-panel": "200ms",
} as const;

const light = {
  ground: "#f4f2ee",
  surface: "#fbfaf8",
  raised: "#ffffff",
  line: "#e6e2db",
  "line-soft": "#eeebe5",
  hover: "rgb(22 19 15/.035)",
  select: "rgb(22 19 15/.06)",
  "ink-1": "#16130f",
  "ink-2": "#5f5a52",
  "ink-3": "#746e64",
  "ink-4": "#b7b1a7",
  jade: "#128a62",
  "jade-text": "#0f7553",
  "jade-tint": "rgb(18 138 98/.09)",
  amber: "#8a5a00",
  "amber-tint": "#f7edd9",
  red: "#b3261e",
  "red-tint": "#f6e3e0",
  "on-ink": "#fbfaf8",
  "p-orbit": "oklch(.62 .09 250)",
  "p-lumen": "oklch(.66 .09 75)",
  "p-home": "oklch(.6 .09 330)",
  shadow: "0 1px 2px rgb(22 19 15/.06),0 8px 24px rgb(22 19 15/.08)",
  scrim: "rgb(22 19 15/.14)",
  ...shared,
} as const;

export type TokenName = keyof typeof light;

const dark: Record<TokenName, string> = {
  ...light,
  ground: "#121110",
  surface: "#191816",
  raised: "#201f1c",
  line: "#2d2b27",
  "line-soft": "#252420",
  hover: "rgb(239 235 228/.035)",
  select: "rgb(239 235 228/.065)",
  "ink-1": "#efebe4",
  "ink-2": "#aaa49a",
  "ink-3": "#8b857c",
  "ink-4": "#57524b",
  jade: "#3fbf8f",
  "jade-text": "#52c99b",
  "jade-tint": "rgb(63 191 143/.11)",
  amber: "#deb15c",
  "amber-tint": "rgb(222 177 92/.11)",
  red: "#ec8075",
  "red-tint": "rgb(236 128 117/.11)",
  "on-ink": "#16130f",
  shadow: "0 1px 2px rgb(0 0 0/.3),0 12px 32px rgb(0 0 0/.36)",
  scrim: "rgb(0 0 0/.36)",
};

export const TOKENS: { light: Record<TokenName, string>; dark: Record<TokenName, string> } = { light, dark };

/** The text tokens: each must read at 4.5:1 or better on the ground, the surface and raised, in both themes. */
export const TEXT_TOKENS = ["ink-1", "ink-2", "ink-3", "jade-text", "amber", "red"] as const satisfies readonly TokenName[];
export const BACKGROUNDS = ["ground", "surface", "raised"] as const satisfies readonly TokenName[];

/** WCAG 2 relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`contrast: expected #rrggbb, got ${hex}`);
  const n = parseInt(m[1]!, 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio of two #rrggbb colours (1 to 21). */
export function contrast(fg: string, bg: string): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Type (founder, 2026-12-10): Geist + Geist Mono, plus Cal Sans for display headings only (page titles, empty-state
 * headlines, the run title). Cal Sans has one weight (400); its titles track at -0.01em, tight but never touching.
 */
export const FONTS = {
  body: "Geist",
  mono: "Geist Mono",
  display: "Cal Sans",
  title: { size: "26px", lineHeight: "32px", tracking: "-.01em" },
} as const;
