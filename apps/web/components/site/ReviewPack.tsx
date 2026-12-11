"use client";

import { useState } from "react";

/**
 * Needs review (Task 29, from the approved page): Keep stamps an item with Sam's seal and puts it in the pack; Archive
 * strikes it out. The words follow the memory docs: a rule reaches agents only once a person keeps it; a fact past its
 * review date stays in the pack, last and marked unconfirmed, until someone checks it. A demo: nothing calls the API.
 */

type Kind = "rule" | "fact";
type State = "open" | "kept" | "archived";

const ITEMS: { kind: Kind; meta: React.ReactNode; text: React.ReactNode; why: string; keep: string; kept: string }[] = [
  {
    kind: "rule",
    meta: (
      <>
        Rule suggested by <b>Codex · lumen-api</b>, 2h ago
      </>
    ),
    text: (
      <>
        Run <code>pnpm db:check</code> before any migration.
      </>
    ),
    why: "After ORB-139 broke staging on 2 Dec.",
    keep: "Keep",
    kept: "Kept by Sam. In every orbit-app task from now on.",
  },
  {
    kind: "fact",
    meta: "Fact · review date passed yesterday",
    text: "Staging runs Postgres 15.",
    why: "Last in the pack, marked unconfirmed, until someone checks it.",
    keep: "Still true",
    kept: "Checked by Sam. Next review in 60 days.",
  },
];

export function ReviewPack() {
  const [states, setStates] = useState<State[]>(["open", "open"]);
  const left = states.filter((s) => s === "open").length;
  const rules = 3 + (states[0] === "kept" ? 1 : 0);
  const facts = 4 + (states[1] === "kept" ? 1 : 0);
  const set = (i: number, s: State) => setStates((all) => all.map((x, j) => (j === i ? s : x)));
  return (
    <div className="pack" data-rise="" style={{ "--i": 2 } as React.CSSProperties} role="group" aria-label="Needs review for orbit-app">
      <div className="pack__head">
        <span>orbit-app · Needs review</span>
        <span className={`count${left === 0 ? " zero" : ""}`} aria-label={`${left} waiting`}>
          {left}
        </span>
      </div>
      {ITEMS.map((it, i) => {
        const st = states[i];
        return (
          <article key={it.kind} className={`item${st === "kept" ? " kept" : st === "archived" ? " archived" : ""}`} data-kind={it.kind}>
            <div className="item__meta">{it.meta}</div>
            <p className="item__text">{it.text}</p>
            <p className="item__why">{it.why}</p>
            {st === "open" ? (
              <div className="item__acts">
                <button type="button" className="btn sm primary" onClick={() => set(i, "kept")}>
                  {it.keep}
                </button>
                <button type="button" className="btn sm" onClick={() => set(i, "archived")}>
                  Archive
                </button>
              </div>
            ) : (
              <div className="item__done" role="status">
                {st === "kept" && (
                  <span className="seal" aria-hidden="true">
                    S
                  </span>
                )}
                <span>{st === "kept" ? it.kept : "Archived. The next agent won’t see it."}</span>
              </div>
            )}
          </article>
        );
      })}
      <div className="pack__foot" aria-live="polite">
        The next agent on orbit-app gets {rules} rules, 2 gotchas and {facts} facts.
      </div>
    </div>
  );
}
