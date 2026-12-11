import { MissionPanel } from "@/components/site/MissionPanel";
import { Faq, NextProduct, Points } from "@/components/site/ProductParts";
import { siteMeta } from "@/lib/site/pages";

export const metadata = siteMeta("/product/mission-control");

const r = (i: number) => ({ "--i": i }) as React.CSSProperties;

/** /product/mission-control (Task 29): the live panel, what you can do from it, and questions. */
export default function MissionControlPage() {
  return (
    <>
      <section className="ctl phero" aria-labelledby="ctl-h">
        <div className="frame">
          <div className="ctl__head">
            <p className="eyebrow" data-rise="">
              04 · Mission control
            </p>
            <h1 className="h1p" id="ctl-h" data-rise="">
              Every agent. One screen. Your call.
            </h1>
            <p className="lede" data-rise="" style={r(1)}>
              See who’s on what, answer the questions they’re stuck on, and step in when something looks wrong. Loops get flagged. A whole run can be undone in one click.
            </p>
          </div>
          <MissionPanel />
        </div>
      </section>

      <Points
        id="do-h"
        title="What you can do from it."
        intro="Live across every project and repo, without reading a terminal."
        items={[
          {
            h: "Waiting on you",
            p: (
              <>
                An agent stuck on a decision calls <code>ask_human</code>. Its run moves to the top with the question. Your answer is saved on the task and reaches the agent at its next call.
              </>
            ),
            tag: "Answer sent. Undo works until it’s read.",
          },
          { h: "Pause, take back, hand off", p: "Pause one task and its lease waits. Take it back to yourself, or hand it to another agent with a note built from the run.", tag: "One Undo reverses each" },
          { h: "Loops get flagged", p: "The same write with the same arguments 5 times in 10 minutes, or the same task claimed a third time in an hour, flags the run as looping.", tag: "5× in 10 min" },
          { h: "Undo run", p: "Everything one run changed in Jade, undone in one go: the claim, edits, notes, checkpoints and memory entries. Your code is never touched.", tag: "Newest change first" },
        ]}
      />

      <Faq
        docs={{ href: "/docs/mission-control", label: "Mission control in the docs" }}
        items={[
          { q: "Can Jade stop a process on my machine?", a: "No, and it doesn’t pretend to. A pause works because the agent hears it at its next call about the task and is told to obey it." },
          { q: "Does Undo run touch my code?", a: "No. Only what is in Jade. Never code, commits or pull requests." },
          { q: "What if someone changed something since?", a: "Then nothing is undone, and Jade says what changed. You choose: keep current, or restore anyway." },
          { q: "What does a loop flag stop?", a: "Nothing. It shows the run as looping, with the reason, so you can look and then pause, take back or clear the flag. Reads never count." },
        ]}
      />
      <NextProduct current="/product/mission-control" />
    </>
  );
}
