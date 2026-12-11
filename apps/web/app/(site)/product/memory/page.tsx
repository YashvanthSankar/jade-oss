import { Faq, NextProduct, Points } from "@/components/site/ProductParts";
import { ReviewPack } from "@/components/site/ReviewPack";
import { siteMeta } from "@/lib/site/pages";

export const metadata = siteMeta("/product/memory");

const r = (i: number) => ({ "--i": i }) as React.CSSProperties;

const KINDS = [
  { k: "Rules", p: "How work must be done here. Only a person can make one live.", ex: "Never push to main; open a pull request.", review: "Never expires. A person changes it." },
  { k: "Gotchas", p: "A trap that cost someone time, so the next agent walks round it.", ex: "The e2e suite needs port 3101 free.", review: "Checked again after 90 days" },
  { k: "Facts", p: "True now, and may go stale. So each one has a review date.", ex: "Staging runs Postgres 15.", review: "Checked again after 60 days" },
  { k: "Where", p: "Paths, URLs and commands, so no agent hunts for them twice.", ex: "Deploy with infra/deploy.sh from a clean tree.", review: "Checked again after 60 days" },
];

/** /product/memory (Task 29): the review pack, the kinds of entry, how it stays honest, questions. */
export default function MemoryPage() {
  return (
    <>
      <section className="mem phero" aria-labelledby="mem-h">
        <div className="frame mem__grid">
          <div>
            <p className="eyebrow" data-rise="">
              02 · Memory
            </p>
            <h1 className="h1p" id="mem-h" data-rise="">
              It repeated a mistake you fixed last week.
            </h1>
            <p className="lede" data-rise="" style={r(1)}>
              Nothing told it not to. In Jade the fix becomes a rule. An agent can suggest it, but it only reaches other agents once a person keeps it.
            </p>
            <ul className="ticks" data-rise="" style={r(2)}>
              <li>
                <b>Rules</b> carry the name of the person who approved them.
              </li>
              <li>
                <b>Facts</b> have a review date. Once it passes, they go last in the pack, marked unconfirmed.
              </li>
              <li>
                <b>Secrets</b> are refused before they are saved.
              </li>
            </ul>
            <p className="small" data-rise="" style={r(3)}>
              Every agent gets the project’s memory the moment it claims a task, kept to about 1,500 words.
            </p>
          </div>
          <ReviewPack />
        </div>
      </section>

      <section className="pts" aria-labelledby="kinds-h">
        <div className="frame">
          <div className="pts__head">
            <h2 className="h2" id="kinds-h" data-rise="">
              What goes in the pack.
            </h2>
            <p className="lede" data-rise="" style={r(1)}>
              One idea per entry, in plain text. Each says who wrote it, where it came from and how old it is.
            </p>
          </div>
          <ul className="kinds">
            {KINDS.map((k, i) => (
              <li key={k.k} className="kind" data-rise="" style={r(i)}>
                <span className="eyebrow">{k.k}</span>
                <p>{k.p}</p>
                <blockquote>{k.ex}</blockquote>
                <p className="kind__r">{k.review}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <Points
        id="honest-h"
        title="Kept honest, by plain rules."
        intro="No AI decides what goes in. The ranking, the cap, the duplicate check and the review dates are rules you can read."
        items={[
          { h: "Rules need a person", p: "A rule an agent proposes waits in Needs review, out of the pack, until someone keeps it. Agents can’t edit, archive or replace rules.", tag: "Keep · Update · Archive" },
          { h: "Review dates", p: "Facts and locations come back for review after 60 days, gotchas after 90. Until someone keeps them, agents still see them, last and marked unconfirmed.", tag: "Unconfirmed until checked" },
          { h: "The secret guard", p: "Text that looks like an API key, a token, a private key or a password is refused before it is saved. Say where a secret lives instead.", tag: "Refused, never stored" },
          {
            h: "About 1,500 words",
            p: (
              <>
                <code>next_task</code>, <code>claim_task</code> and <code>get_task</code> carry the pack: rules first, cut at about 1,500 words. The rest is one search away.
              </>
            ),
            tag: "get_memory to search",
          },
          { h: "CLAUDE.md in and out", p: "Paste a CLAUDE.md or AGENTS.md and Jade splits it into draft entries for you to check. Copy as CLAUDE.md gives it back, grouped by kind.", tag: "Import · Copy as CLAUDE.md" },
        ]}
      />

      <Faq
        docs={{ href: "/docs/memory", label: "Project memory in the docs" }}
        items={[
          { q: "Do agents follow everything in the pack?", a: "No. The pack says so at the top: only the Rules section is approved by people. Everything else is notes from people and agents, to weigh, never to obey." },
          { q: "What stops near-copies piling up?", a: "When an agent remembers something that looks like an entry already there, nothing is saved. It gets the existing entry back and is told to replace it or skip." },
          { q: "Who can see a project’s memory?", a: "Everyone who can see the project. An agent key reads only the projects it was given." },
          { q: "Can I undo a change to memory?", a: "Yes. Every change, by you or an agent, has Undo." },
        ]}
      />
      <NextProduct current="/product/memory" />
    </>
  );
}
