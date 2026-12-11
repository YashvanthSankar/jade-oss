import type { RunDisplay } from "@jade/core";
import { Icon, type IconName } from "@/components/ui/Icon";
import { StateGlyph } from "@/components/ui/StateGlyph";
import { PreviewRing } from "./PreviewRing";
import s from "./nowPreview.module.css";

/**
 * The site's picture of the product (redesign Task 9): Jade's Now screen, drawn from the app's own primitives (the
 * state glyphs, the lease ring, the tokens, the row sizes) with fictional data. Presentational only: no hooks, no API,
 * nothing to click. Its own layout at every width, so the text stays crisp instead of being a scaled screenshot. The
 * only motion is the lease rings (PreviewRing), the product's signature. Fictional: Sam, Orbit / Lumen / Home, the repos
 * orbit-app / lumen-api / hub-web, and Claude Code, Codex and Cursor.
 */

const NAV: { icon: IconName; label: string; on?: boolean; count?: React.ReactNode }[] = [
  { icon: "now", label: "Now", on: true },
  { icon: "inbox", label: "Inbox", count: <span className={s.amber}>3</span> },
  {
    icon: "agents",
    label: "Agents",
    count: (
      <span className={s.live}>
        <i />4
      </span>
    ),
  },
  { icon: "tasks", label: "My tasks", count: 5 },
];
const PROJECTS = [
  ["Orbit", "var(--p-orbit)", 9],
  ["Lumen", "var(--p-lumen)", 6],
  ["Home", "var(--p-home)", 4],
] as const;

interface Run {
  state: RunDisplay;
  agent: string;
  repo: string;
  ref: string;
  title: string;
  step: [number, number];
  last: string;
  ring: { leftMin: number; tone?: "live" | "held" | "paused"; callIn?: number };
}
// Leases are the product default, 2 h, renewed on every call: each ring's time left follows its last call.
const RUNS: Run[] = [
  { state: "waiting_on_you", agent: "Claude Code", repo: "orbit-app @ feat/passkeys", ref: "ORB-12", title: "Move sign-in to passkeys", step: [4, 7], last: "asked 4m ago", ring: { leftMin: 116, tone: "held" } },
  { state: "working", agent: "Codex", repo: "lumen-api @ feat/export-limits", ref: "LUM-8", title: "Rate-limit the export endpoint", step: [2, 5], last: "13s ago", ring: { leftMin: 119.8, callIn: 2400 } },
  { state: "working", agent: "Claude Code", repo: "hub-web @ chore/deps", ref: "HOM-6", title: "Update dependencies and fix the type errors", step: [5, 6], last: "1m ago", ring: { leftMin: 119 } },
  { state: "paused", agent: "Cursor", repo: "orbit-app @ fix/onboarding", ref: "ORB-15", title: "Rewrite the onboarding empty state", step: [1, 4], last: "paused by Sam", ring: { leftMin: 92, tone: "paused" } },
];

function Steps({ at, of, state }: { at: number; of: number; state: RunDisplay }) {
  return (
    <span className={s.step}>
      <span>
        Step {at} of {of}
      </span>
      <span className={s.segs} aria-hidden>
        {Array.from({ length: of }, (_, i) => (
          <i key={i} className={i + 1 < at ? s.done : i + 1 === at ? s[`now_${state}`] : undefined} />
        ))}
      </span>
    </span>
  );
}

const Kbd = ({ k }: { k: string }) => <span className="kbd">{k}</span>;

export function NowPreview({ host }: { host: string }) {
  return (
    <figure className={s.frame} role="img" aria-label="Jade Now screen, with sample data: three things waiting on you and four live agents.">
      <div className={s.bar} aria-hidden>
        <i />
        <i />
        <i />
        <span>{host}/now</span>
      </div>
      <div className={s.app} aria-hidden>
        <div className={s.side}>
          <div className={s.ws}>
            <span className={s.wsmark}>S</span>
            <span>Sam’s studio</span>
            <Icon name="down" size={14} className={s.i3} />
          </div>
          <div className={s.search}>
            <Icon name="search" size={14} />
            <span>Search or ask</span>
            <Kbd k="⌘K" />
          </div>
          {NAV.map((n) => (
            <div key={n.label} className={`${s.nav} ${n.on ? s.on : ""}`}>
              <Icon name={n.icon} size={16} className={s.ic} />
              <span>{n.label}</span>
              {n.count !== undefined && <span className={s.count}>{n.count}</span>}
            </div>
          ))}
          <div className={s.group}>
            <span>Projects</span>
            <Icon name="plus" size={14} />
          </div>
          {PROJECTS.map(([name, color, n]) => (
            <div key={name} className={s.nav}>
              <span className={s.pdot}>
                <span className="dot" style={{ background: color }} />
              </span>
              <span>{name}</span>
              <span className={s.count}>{n}</span>
            </div>
          ))}
          <div className={s.sideFoot}>
            <div className={s.nav}>
              <Icon name="settings" size={16} className={s.ic} />
              <span>Settings</span>
            </div>
            <div className={s.nav}>
              <span className="av">S</span>
              <span>Sam</span>
            </div>
          </div>
        </div>

        <div className={s.main}>
          <div className={s.hdr}>
            <span className={s.h1}>Now</span>
            <span className={s.sub}>Since yesterday, agents closed 3 tasks and 1 claim expired.</span>
            <span className={s.sp} />
            <span className={s.chip}>
              All projects <Icon name="down" size={14} />
            </span>
            <span className="btn primary">
              New task <Kbd k="C" />
            </span>
          </div>

          <div className={s.secH}>
            <b>Needs you</b>
            <span className={s.i3}>3</span>
            <span className={s.sp} />
            <span className={`${s.i2} ${s.hideS}`}>Open Inbox</span>
          </div>
          <div className={s.needs}>
            <div className={s.need}>
              <div className={s.needH}>
                <StateGlyph state="waiting_on_you" bare />
                <b>Claude Code asks</b>
                <span className="mono">ORB-12</span>
                <span className={s.t}>Move sign-in to passkeys</span>
                <span className={s.sp} />
                <span className={`mono ${s.hideS}`}>orbit-app @ feat/passkeys</span>
                <span className={s.time}>4m</span>
              </div>
              <div className={s.body}>
                <p className={s.q}>Existing users still have passwords. Should I keep password sign-in as a fallback for 30 days, or move everyone to passkeys at once?</p>
                <div className={s.answer}>
                  <span className={s.opt}>Keep both for 30 days</span>
                  <span className={s.opt}>Passkeys only</span>
                  <span className={`${s.or} ${s.hideS}`}>or</span>
                  <span className={`${s.field} ${s.hideS}`}>Write an answer…</span>
                  <span className={`btn primary ${s.hideS}`}>
                    Answer <Kbd k="↵" />
                  </span>
                </div>
              </div>
            </div>
            <div className={s.need}>
              <div className={s.needH}>
                <Icon name="memory" size={14} className={s.i3} />
                <b>Rule to approve</b>
                <span className={`${s.i3} ${s.hideS}`}>from Codex on</span>
                <span className="mono">LUM-8</span>
                <span className={`${s.t} ${s.hideS}`}>Rate-limit the export endpoint</span>
                <span className={s.sp} />
                <span className={s.time}>22m</span>
              </div>
              <div className={s.body}>
                <div className={s.rule}>
                  Before any migration in <code>lumen-api</code>, run <code>pnpm db:check</code> and stop if it fails.
                </div>
                <div className={s.foot}>
                  <span className={`${s.i3} ${s.hideS}`}>Every agent working in Lumen will read this.</span>
                  <span className={s.sp} />
                  <span className="btn ghost">
                    Archive <Kbd k="E" />
                  </span>
                  <span className="btn primary">
                    Approve rule <Kbd k="A" />
                  </span>
                </div>
              </div>
            </div>
            <div className={`${s.need} ${s.hideS}`}>
              <div className={s.needH}>
                <StateGlyph state="expired" bare />
                <b>Claim expired</b>
                <span className={s.i3}>Cursor on</span>
                <span className="mono">HOM-4</span>
                <span className={s.t}>Fix the energy chart time zone</span>
                <span className={s.sp} />
                <span className={s.time}>38m</span>
              </div>
              <div className={s.body}>
                <p className={s.p}>
                  No calls for 2 h, so the lease ran out at 13:40. Last checkpoint: <b>step 3 of 5, a test for the DST edge case written.</b>
                </p>
                <div className={s.foot}>
                  <span className={s.sp} />
                  <span className="btn ghost">Take it myself</span>
                  <span className="btn">Resume from checkpoint</span>
                  <span className="btn primary">
                    Reassign <Icon name="down" size={14} />
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className={`${s.secH} ${s.gap}`}>
            <b>Live agents</b>
            <span className={s.i3}>4</span>
            <span className={s.sp} />
            <span className={`${s.i3} ${s.hideS}`}>Leases renew on every call</span>
          </div>
          <div className={s.rows}>
            {RUNS.map((r) => (
              <div key={r.ref} className={s.row}>
                <span className={s.stc}>
                  <StateGlyph state={r.state} />
                </span>
                <span className={s.who}>
                  <b>{r.agent}</b>
                  <span className="mono">{r.repo}</span>
                </span>
                <span className={s.task}>
                  <span className="mono">{r.ref}</span>
                  <span className={s.title}>{r.title}</span>
                </span>
                <Steps at={r.step[0]} of={r.step[1]} state={r.state} />
                <span className={s.last}>{r.last}</span>
                <PreviewRing leftMin={r.ring.leftMin} tone={r.ring.tone} callIn={r.ring.callIn} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </figure>
  );
}
