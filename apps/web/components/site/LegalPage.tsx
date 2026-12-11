import { LEGAL_UPDATED } from "@/lib/legal";

/** The shell of a legal page (Task 31): site header and footer come from the layout; this is the title and prose. */
export function LegalPage({ slug, title, lead, children }: { slug: string; title: string; lead: string; children: React.ReactNode }) {
  return (
    <article data-page={slug} aria-labelledby="legal-h">
      <header className="frame dhead">
        <div className="eyebrow" data-rise="">
          Legal
        </div>
        <h1 className="h1p" id="legal-h" data-rise="">
          {title}
        </h1>
        <p className="lead-p" data-rise="" style={{ "--i": 1 } as React.CSSProperties}>
          {lead} Last updated {LEGAL_UPDATED}.
        </p>
      </header>
      <div className="frame">
        <div className="prose">{children}</div>
      </div>
    </article>
  );
}
