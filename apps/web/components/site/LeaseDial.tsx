"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

/**
 * The live lease dial (Task 29, ported from the approved page's lease.js). The ring is the lease on ORB-142; every call
 * Claude Code makes renews it. "Grab it with Cursor" is refused while the lease is live. "Crash Claude Code" stops the
 * calls; the demo then skips the two quiet hours, the lease runs out, the task returns to the queue with its
 * checkpoint, and Cursor claims it. A demo only: nothing here calls the API.
 */

type Mode = "live" | "quiet" | "requeued" | "done";

// 24 ticks around the dial, long and short in turn
const TICKS = Array.from({ length: 24 }, (_, i) => {
  const a = (i / 24) * Math.PI * 2;
  const r1 = 222,
    r2 = i % 2 ? 230 : 238;
  const f = (n: number) => Math.round(n * 1000) / 1000;
  return { x1: f(220 + Math.cos(a) * r1), y1: f(220 + Math.sin(a) * r1), x2: f(220 + Math.cos(a) * r2), y2: f(220 + Math.sin(a) * r2) };
});

export function LeaseDial({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<Mode>("live");
  const [log, setLog] = useState("Claude Code is working on step 4 of 7.");
  const [bump, setBump] = useState(0);
  const dial = useRef<HTMLElement>(null);
  const arc = useRef<SVGCircleElement>(null);
  const stateEl = useRef<HTMLDivElement>(null);
  const sim = useRef({ mode: "live" as Mode, lease: 1, since: 4, phaseT: 0 });

  const go = (m: Mode) => {
    sim.current.mode = m;
    sim.current.phaseT = 0;
    setMode(m);
  };

  useEffect(() => {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = performance.now();
    const s = sim.current;
    const setState = (t: string) => {
      if (stateEl.current && stateEl.current.textContent !== t) stateEl.current.textContent = t;
    };
    const frame = (ms: number) => {
      const dt = Math.min(0.05, (ms - last) / 1000);
      last = ms;
      if (s.mode === "live") {
        // a call every few seconds renews the lease back to the full two hours
        s.since += dt;
        s.lease = Math.max(0.9, 1 - s.since * 0.012);
        if (s.since > 7) {
          s.since = 0;
          s.lease = 1;
          setState("Last call just now. Renewed.");
        } else setState(`Last call ${Math.floor(s.since)}s ago. Expires 2h after the last call.`);
      } else if (s.mode === "quiet") {
        s.phaseT += dt;
        // two quiet hours, shown in about three seconds
        const hrs = Math.min(2, s.phaseT / 1.5);
        s.lease = 1 - hrs / 2;
        const h = Math.floor(hrs),
          m = Math.floor((hrs - h) * 60);
        setState(`No calls for ${h}h ${String(m).padStart(2, "0")}m.`);
        if (hrs >= 2) {
          s.lease = 0;
          go("requeued");
          setState("Step 4 of 7 done. Next: run the migration.");
          setLog("The claim expired after 2h with no activity. ORB-142 is back in the queue.");
        }
      } else if (s.mode === "requeued") {
        s.phaseT += dt;
        if (s.phaseT > 1.6) {
          s.lease = 1;
          go("done");
          setState("Resumed at step 5 of 7.");
          setLog("Cursor · hub-web claimed it and started from the checkpoint.");
        }
      }
      if (arc.current) arc.current.style.strokeDashoffset = String(1000 * (1 - Math.max(0, Math.min(1, s.lease))));
      if (!reduce || s.mode !== "done") raf = requestAnimationFrame(frame);
      else raf = 0;
    };
    raf = requestAnimationFrame(frame);
    // reduced motion stops the loop once Cursor has it; Reset starts it again
    const restart = () => {
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    dial.current?.addEventListener("dial:restart", restart);
    const el = dial.current;
    return () => {
      cancelAnimationFrame(raf);
      el?.removeEventListener("dial:restart", restart);
    };
  }, []);

  useEffect(() => {
    if (!bump || !dial.current) return;
    const el = dial.current;
    el.classList.remove("bump");
    void el.offsetWidth;
    el.classList.add("bump");
  }, [bump]);

  const grab = () => {
    if (sim.current.mode !== "live") return;
    setBump((n) => n + 1);
    setLog("Cursor · hub-web asked for ORB-142. Refused: it’s leased to Claude Code.");
  };
  const crash = () => {
    const s = sim.current;
    if (s.mode === "done") {
      s.since = 0;
      s.lease = 1;
      go("live");
      setLog("Claude Code is working on step 4 of 7.");
      dial.current?.dispatchEvent(new Event("dial:restart"));
      return;
    }
    if (s.mode !== "live") return;
    go("quiet");
    setLog("Claude Code · orbit-app stopped responding at step 4 of 7.");
  };

  const busy = mode === "quiet" || mode === "requeued";
  return (
    <div className="frame lease__grid">
      <div className="lease__copy">
        {children}
        <div className="lease__acts" data-rise="" style={{ "--i": 3 } as React.CSSProperties}>
          <button className="btn primary lg" type="button" onClick={grab} disabled={mode !== "live"}>
            Grab it with Cursor
          </button>
          <button className="btn lg" type="button" onClick={crash} disabled={busy}>
            {mode === "done" ? "Reset" : "Crash Claude Code"}
          </button>
        </div>
      </div>

      <figure ref={dial} className="dial" data-rise="" style={{ "--i": 2 } as React.CSSProperties} aria-label="A live lease on task ORB-142" data-to={mode === "done" ? "cursor" : undefined}>
        <svg className="dial__svg" viewBox="0 0 440 440" aria-hidden="true">
          <circle className="dial__track" cx="220" cy="220" r="196" />
          <circle ref={arc} className="dial__arc" cx="220" cy="220" r="196" pathLength={1000} />
          <g>
            {TICKS.map((t, i) => (
              <line key={i} className="tick" {...t} />
            ))}
          </g>
        </svg>
        <div className="dial__card" data-ui="">
          <div className="ref">
            <span className="sq" />
            ORB-142
          </div>
          <div className="ttl">Migrate sessions table</div>
          <div className="who">
            {mode === "requeued" ? (
              "Back in the queue, with its checkpoint"
            ) : (
              <>
                Leased to <b>{mode === "done" ? "Cursor · hub-web" : "Claude Code · orbit-app"}</b>
              </>
            )}
          </div>
          <div className="state" ref={stateEl}>
            Last call 4s ago. Renewed.
          </div>
        </div>
        <figcaption className="dial__log" aria-live="polite">
          {log}
        </figcaption>
      </figure>
    </div>
  );
}
