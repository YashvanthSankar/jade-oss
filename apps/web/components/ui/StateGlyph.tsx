import type { RunDisplay } from "@jade/core";
import u from "./ui.module.css";

/**
 * One agent state, one glyph and one colour (the redesign's state set, mockups/jade.js `G`). The words come from
 * runDisplay(): there is no "Claiming" (nothing in the data says an agent is claiming).
 */
export const STATE_WORD: Record<RunDisplay, string> = {
  working: "Working",
  quiet: "Quiet",
  looping: "Looping",
  waiting_on_you: "Waiting on you",
  paused: "Paused",
  expired: "Expired",
  ended: "Done",
};

const GLYPH: Record<RunDisplay, React.ReactNode> = {
  working: (
    <>
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="8" cy="8" r="2.4" fill="currentColor" />
    </>
  ),
  quiet: <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />,
  waiting_on_you: (
    <>
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 2.5a5.5 5.5 0 0 0 0 11z" fill="currentColor" />
    </>
  ),
  // A ring with a turning arrow inside: the same step, again and again.
  looping: (
    <>
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.3 7.1A2.4 2.4 0 1 0 10 9.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M10.7 5.6v1.8H8.9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  paused: (
    <>
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M6.6 6v4M9.4 6v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </>
  ),
  expired: (
    <>
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M4.4 11.6 11.6 4.4" stroke="currentColor" strokeWidth="1.5" />
    </>
  ),
  ended: (
    <>
      <circle cx="8" cy="8" r="6.25" fill="currentColor" />
      <path d="m5.5 8.15 1.7 1.7 3.3-3.5" fill="none" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
};

/** The glyph alone (`bare`), or the glyph and its word, tinted by state. */
export function StateGlyph({ state, bare, className, label }: { state: RunDisplay; bare?: boolean; className?: string; /** Words other than the state's own (an ended run's outcome). */ label?: string }) {
  return (
    <span className={`${u.st} ${u[`st_${state}`]} ${className ?? ""}`} data-state={state} aria-label={bare ? (label ?? STATE_WORD[state]) : undefined} role={bare ? "img" : undefined}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
        {GLYPH[state]}
      </svg>
      {!bare && <span>{label ?? STATE_WORD[state]}</span>}
    </span>
  );
}
