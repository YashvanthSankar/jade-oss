import { Blocks, Inlines } from "@/components/docs/Markdown";
import type { MarkdownPage } from "@/lib/site/trust";

/**
 * A long-form site page from Markdown (Task 36: the guides, the comparison and the roadmap), in the same frame as
 * /security: the eyebrow, title and lead, then the sections' contents beside the prose. `after` closes the article
 * (related reading), inside the prose column.
 */
export function ArticlePage({ page, eyebrow, name, after }: { page: MarkdownPage; eyebrow: string; name: string; after?: React.ReactNode }) {
  return (
    <article data-page={name} aria-labelledby={`${name}-h`}>
      <header className="frame dhead">
        <div className="eyebrow" data-rise="">
          {eyebrow}
        </div>
        <h1 className="h1p art__h" id={`${name}-h`} data-rise="">
          {page.title}
        </h1>
        {page.lead?.type === "paragraph" && (
          <p className="lead-p art__lead" data-rise="" style={{ "--i": 1 } as React.CSSProperties}>
            <Inlines nodes={page.lead.children} />
          </p>
        )}
      </header>
      <div className="frame doc">
        <nav className="toc" aria-label="On this page">
          <ol>
            {page.sections.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`}>{s.text}</a>
              </li>
            ))}
          </ol>
        </nav>
        <div className="prose">
          <Blocks blocks={page.body} />
          {after}
        </div>
      </div>
    </article>
  );
}

/** "Keep reading": links to related pages, at the end of an article. */
export function Related({ links }: { links: { href: string; title: string; text: string }[] }) {
  return (
    <aside className="rel" aria-labelledby="rel-h">
      <h2 id="rel-h">Keep reading</h2>
      <ul className="rel__list">
        {links.map((l) => (
          <li key={l.href}>
            <a href={l.href}>
              <span className="rel__t">{l.title}</span>
              <span className="rel__p">{l.text}</span>
            </a>
          </li>
        ))}
      </ul>
    </aside>
  );
}
