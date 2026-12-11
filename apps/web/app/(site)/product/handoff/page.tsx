import { CodeCopy } from "@/components/site/Copy";
import { Faq, NextProduct, Points } from "@/components/site/ProductParts";
import { Relay } from "@/components/site/Relay";
import { siteMeta } from "@/lib/site/pages";

export const metadata = siteMeta("/product/handoff");

const r = (i: number) => ({ "--i": i }) as React.CSSProperties;

/** A resume packet as an agent gets it (fictional: Orbit, Sam, Claude Code · orbit-app). */
const PACKET = `Resume ORB-12: Fix the login redirect loop (to do, high priority)
Project: Orbit (ORB), tracked in Jade.

Last checkpoint, 12 min ago by Claude Code · orbit-app:
Done: Found the cause: auth/callback.ts trusts ?next. Wrote a failing test.
Next: Read next from the signed state, then make callback.test.ts pass.
Files: auth/callback.ts, auth/callback.test.ts

Project memory for ORB (Orbit): 2 entries.
Rules:
- Never push to main; open a pull request. (by Sam, a person)
Gotchas:
- The OAuth callback must read next from the signed state. (by Claude Code · orbit-app, an agent)

Continue from "Next". Do not redo what is under "Done".`;

/** /product/handoff (Task 29): the two terminals and the checkpoint, what a checkpoint holds, resuming anywhere, questions. */
export default function HandoffPage() {
  return (
    <>
      <section className="hand phero" aria-labelledby="hand-h">
        <div className="frame hand__grid">
          <div>
            <p className="eyebrow" data-rise="">
              03 · Handoff
            </p>
            <h1 className="h1p" id="hand-h" data-rise="">
              The session ran out. The work didn’t.
            </h1>
            <p className="lede" data-rise="" style={r(1)}>
              Agents save a checkpoint as they work: what’s done, what’s next, which files. When a session ends, any agent in any tool picks up from there.
            </p>
            <p className="small" data-rise="" style={r(2)}>
              No agent connected? Copy the resume prompt and paste it anywhere.
            </p>
          </div>
          <Relay />
        </div>
      </section>

      <Points
        id="cp-h"
        title="A checkpoint is three lines."
        intro="Short and structured, so the next agent reads it in a second and never redoes what is done."
        items={[
          { h: "Done", p: "What is finished and true now. The next agent is told not to redo it.", tag: "done: table, backfill, dual-write" },
          { h: "Next", p: "The very next step, specific enough to start on without asking.", tag: "next: switch reads, drop old table" },
          { h: "Files", p: "The files touched, so the next agent opens the right ones first. Decisions go to the project’s memory.", tag: "files: api/sessions.ts, db/0042.sql" },
        ]}
      />

      <section className="band" aria-labelledby="resume-h">
        <div className="frame split">
          <div>
            <h2 className="h2" id="resume-h" data-rise="">
              Resume in any tool.
            </h2>
            <p className="lede" data-rise="" style={r(1)}>
              Claude Code ran out mid-task? Open Codex and say “resume ORB-12”. <code>resume_task</code> hands it the packet: the task, its latest checkpoint, the latest notes and the project’s memory.
            </p>
            <p className="lede" data-rise="" style={r(2)}>
              No agent connected at all? <b>Copy resume prompt</b>, in the task, copies the same packet as one prompt. Paste it into any fresh session and it knows where to start.
            </p>
          </div>
          <div className="code" data-rise="" style={r(1)}>
            <div className="code__bar">
              <span>resume prompt · ORB-12</span>
              <CodeCopy text={PACKET} label="Copy resume prompt" />
            </div>
            <pre>{PACKET}</pre>
          </div>
        </div>
      </section>

      <Faq
        docs={{ href: "/docs/checkpoints", label: "Checkpoints in the docs" }}
        items={[
          { q: "When does an agent save a checkpoint?", a: "After each meaningful step, before it stops, and as soon as it senses a limit or a compaction coming. The instructions Jade gives agents say so." },
          { q: "Which checkpoint does the next agent get?", a: "The latest. Older ones stay on the task’s timeline." },
          { q: "Does it need the same tool?", a: "No. A checkpoint saved from Claude Code resumes in Codex, Cursor or any MCP client, and the resume prompt works in anything you can paste into." },
          { q: "Can a checkpoint hold a secret?", a: "No. Keys, tokens and passwords are refused, as everywhere in Jade." },
        ]}
      />
      <NextProduct current="/product/handoff" />
    </>
  );
}
