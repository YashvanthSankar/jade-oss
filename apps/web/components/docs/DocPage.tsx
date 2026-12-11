import Link from "next/link";
import type { ReactNode } from "react";
import { loadDoc } from "@/lib/docs/content";
import { docHref, docMarkdownHref, neighbours } from "@/lib/docs/manifest";
import { Blocks, Inlines } from "./Markdown";
import { PageActions } from "./PageActions";
import { Toc } from "./Toc";
import s from "./docs.module.css";

const Arrow = ({ left = false }: { left?: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" style={left ? { transform: "scaleX(-1)" } : undefined}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

/** One docs page: its section, title, lead, actions, body, previous and next, and "On this page". */
export function DocPage({ slug, after }: { slug: string; after?: ReactNode }) {
  const doc = loadDoc(slug);
  const { prev, next } = neighbours(slug);
  return (
    <div className={s.page}>
      <article className={s.article} data-doc={slug}>
        <header className={s.head}>
          <div className={s.eyebrow}>{doc.section}</div>
          <h1 className={s.title}>{doc.title}</h1>
          {doc.lead && doc.lead.type === "paragraph" && (
            <p className={s.lead}>
              <Inlines nodes={doc.lead.children} />
            </p>
          )}
          <PageActions markdown={doc.markdown} mdHref={docMarkdownHref(slug)} />
        </header>
        {after}
        <div className={s.prose}>
          <Blocks blocks={doc.body} />
        </div>
        <nav className={s.pager} aria-label="Previous and next">
          {prev ? (
            <Link href={docHref(prev.slug)} className={s.pagerLink}>
              <span className={s.pagerDir}>
                <Arrow left /> Previous
              </span>
              <span className={s.pagerTitle}>{prev.title}</span>
            </Link>
          ) : (
            <span />
          )}
          {next ? (
            <Link href={docHref(next.slug)} className={`${s.pagerLink} ${s.pagerNext}`}>
              <span className={s.pagerDir}>
                Next <Arrow />
              </span>
              <span className={s.pagerTitle}>{next.title}</span>
            </Link>
          ) : (
            <span />
          )}
        </nav>
        <footer className={s.foot}>
          <span>Jade docs</span>
          <span>
            For agents: <a href={docMarkdownHref(slug)}>this page as Markdown</a> · <a href="/llms.txt">llms.txt</a> · <a href="/openapi.json">openapi.json</a>
          </span>
        </footer>
      </article>
      <aside className={s.tocCol}>
        <Toc items={doc.toc} />
      </aside>
    </div>
  );
}
