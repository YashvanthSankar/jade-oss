"use client";

import type { RunDisplay } from "@jade/core";
import { useState } from "react";
import { StateGlyph } from "@/components/ui/StateGlyph";

/**
 * Mission control (Task 29, from the approved page): answer the question that waits on you, pause, take back, hand off
 * and undo a looping run. The words follow the mission control docs. A demo: nothing here calls the API.
 */

type St = "work" | "wait" | "loop" | "paused" | "done";
type Act = "pause" | "take" | "hand" | "undo";
interface Run {
  key: string;
  name: string;
  ref: string;
  sub: string;
  st: St;
  label: string;
  acts: Act[];
  gone?: boolean;
  paused?: boolean;
}

const START: Run[] = [
  { key: "a", name: "Claude Code · orbit-app", ref: "ORB-147", sub: "ORB-147 · Rate-limit the export API · step 3 of 5", st: "work", label: "Working", acts: ["pause", "take"] },
  { key: "b", name: "Codex · orbit-app", ref: "ORB-142", sub: "ORB-142 · Migrate sessions table · resumed from checkpoint", st: "work", label: "Working", acts: ["pause", "hand"] },
  { key: "c", name: "Cursor · hub-web", ref: "HUB-88", sub: "HUB-88 · Rebuild settings page · asked you a question", st: "wait", label: "Waiting on you", acts: ["pause"] },
  { key: "d", name: "Claude Code · lumen-api", ref: "LUM-61", sub: "LUM-61 · Fix flaky upload test · same edit 6 times in 10 min", st: "loop", label: "Looping", acts: ["undo"] },
];
/** The state set (runDisplay): one glyph and one colour each. */
const GLYPH: Record<St, RunDisplay> = { work: "working", wait: "waiting_on_you", loop: "looping", paused: "paused", done: "ended" };
const ACT_LABEL: Record<Act, string> = { pause: "Pause", take: "Take back", hand: "Hand off", undo: "Undo run" };

export function MissionPanel() {
  const [runs, setRuns] = useState(START);
  const [answer, setAnswer] = useState<string | null>(null);
  const [log, setLog] = useState("Try the buttons. Nothing here touches your code.");
  const patch = (key: string, p: Partial<Run>) => setRuns((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));

  const answerWith = (a: string) => {
    setAnswer(a);
    patch("c", { st: "work", label: "Working", sub: `HUB-88 · Rebuild settings page · you said: ${a}` });
    setLog(`Your answer went to Cursor and was saved on HUB-88: “${a}”`);
  };
  const act = (r: Run, a: Act) => {
    if (a === "pause") {
      if (r.paused) {
        patch(r.key, { paused: false, st: "work", label: "Working" });
        setLog(`${r.name} resumed ${r.ref}.`);
      } else {
        patch(r.key, { paused: true, st: "paused", label: "Paused" });
        setLog(`${r.name} paused. It finishes its current call and waits. The lease holds.`);
      }
    } else if (a === "take") {
      patch(r.key, { st: "done", label: "Taken back", gone: true, acts: [] });
      setLog(`${r.ref} is back with Sam, with ${r.name}’s last checkpoint attached.`);
    } else if (a === "hand") {
      patch(r.key, { st: "work", label: "Handed off", name: "Claude Code · orbit-app", acts: [] });
      setLog(`${r.ref} handed to Claude Code with a note: done so far, next steps, files.`);
    } else {
      patch(r.key, { st: "done", label: "Run undone", gone: true, acts: [] });
      setLog(`Undo run: every change ${r.name} made in Jade during ${r.ref} is reverted. Your code is never touched.`);
    }
  };

  return (
    <div className="mc" data-rise="" style={{ "--i": 2 } as React.CSSProperties}>
      <div className="mc__t">
        <b>Needs you</b> <span className="mc__n">{answer ? 0 : 1}</span>
      </div>
      <div className="ask">
        <div className="ask__who">
          <StateGlyph state={answer ? "working" : "waiting_on_you"} bare />
          <b>Cursor asks</b>
          <span className="mono">HUB-88</span>
          <span>Rebuild settings page</span>
        </div>
        <p className="ask__q" style={answer ? { opacity: 0.55 } : undefined}>
          Keep the old settings URL as a redirect, or remove it?
        </p>
        {answer ? (
          <p className="ask__done">Answer sent. Cursor carries on.</p>
        ) : (
          <div className="ask__a">
            <button className="btn sm primary" type="button" onClick={() => answerWith("Keep it as a redirect.")}>
              Keep as redirect
            </button>
            <button className="btn sm" type="button" onClick={() => answerWith("Remove it.")}>
              Remove it
            </button>
          </div>
        )}
      </div>
      <div className="mc__t mc__t--live">
        <b>Live agents</b> <span className="mc__n">{runs.filter((r) => !r.gone).length}</span>
      </div>
      <div className="mc__rows">
        {runs.map((r) => (
          <div key={r.key} className={`run${r.gone ? " gone" : ""}`} data-run={r.key}>
            <span className={`run__st st--${r.st}`}>
              <StateGlyph state={GLYPH[r.st]} bare />
              <span>{r.label}</span>
            </span>
            <div className="run__m">
              <b>{r.name}</b>
              <span>{r.sub}</span>
            </div>
            <div className="run__x">
              {r.acts.map((a) => (
                <button key={a} className="btn sm" type="button" onClick={() => act(r, a)} aria-label={`${a === "pause" && r.paused ? "Resume" : ACT_LABEL[a]} ${r.name}`}>
                  {a === "pause" && r.paused ? "Resume" : ACT_LABEL[a]}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <p className="mc__log" aria-live="polite">
        {log}
      </p>
    </div>
  );
}
