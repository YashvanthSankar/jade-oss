import { JsonLd } from "@/components/site/JsonLd";
import { GUIDES, guideHref, siteMeta } from "@/lib/site/pages";
import { breadcrumbs } from "@/lib/site/schema";

export const metadata = siteMeta("/guides");

const Arrow = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

/** /guides (Task 36): the guides, each with the question it answers, then the comparison and the roadmap. */
export default function GuidesIndex() {
  return (
    <div data-page="guides">
      <JsonLd
        data={breadcrumbs([
          { name: "Jade", path: "/" },
          { name: "Guides", path: "/guides" },
        ])}
      />
      <header className="frame dhead">
        <div className="eyebrow" data-rise="">
          Guides
        </div>
        <h1 className="h1p" id="guides-h" data-rise="">
          Running coding agents, in practice
        </h1>
        <p className="lead-p" data-rise="" style={{ "--i": 1 } as React.CSSProperties}>
          Answers to the questions that come up once several agents work at the same time: collisions, memory, session limits and supervision. Each guide shows the setup step by step.
        </p>
      </header>
      <div className="frame">
        <ol className="gl" aria-labelledby="guides-h">
          {GUIDES.map((g, i) => (
            <li key={g.slug}>
              <a href={guideHref(g.slug)}>
                <span className="gl__n" aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span className="gl__t">{g.title}</span>
                <span className="gl__q">{g.question}</span>
                <span className="gl__go">
                  <Arrow />
                </span>
              </a>
            </li>
          ))}
        </ol>
        <p className="gl__more">
          Choosing a tool? <a className="link" href="/compare">How Jade compares</a> with Linear, GitHub Issues, Vibe Kanban, Task Master, Beads and Backlog.md. What comes next is on the{" "}
          <a className="link" href="/roadmap">roadmap</a>.
        </p>
      </div>
    </div>
  );
}
