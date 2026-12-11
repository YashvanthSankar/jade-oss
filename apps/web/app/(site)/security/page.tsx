import { Blocks, Inlines } from "@/components/docs/Markdown";
import { loadTrustPage } from "@/lib/site/trust";
import { siteMeta } from "@/lib/site/pages";

export const metadata = siteMeta("/security");

/** /security (Tasks 28, 29): the facts from the security docs, in plain words, with no claim the code doesn't back. */
export default function SecurityPage() {
  const page = loadTrustPage("security");
  const sections = page.body.flatMap((b) => (b.type === "heading" && b.depth === 2 ? [{ id: b.id, text: b.text }] : []));
  return (
    <article data-page="security" aria-labelledby="sec-h">
      <header className="frame dhead">
        <div className="eyebrow" data-rise="">
          Trust
        </div>
        <h1 className="h1p" id="sec-h" data-rise="">
          {page.title}
        </h1>
        {page.lead?.type === "paragraph" && (
          <p className="lead-p" data-rise="" style={{ "--i": 1 } as React.CSSProperties}>
            <Inlines nodes={page.lead.children} />
          </p>
        )}
      </header>
      <div className="frame doc">
        <nav className="toc" aria-label="On this page">
          <ol>
            {sections.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`}>{s.text}</a>
              </li>
            ))}
          </ol>
        </nav>
        <div className="prose">
          <Blocks blocks={page.body} />
        </div>
      </div>
    </article>
  );
}
