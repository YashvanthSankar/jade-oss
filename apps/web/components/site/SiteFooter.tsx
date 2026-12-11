import Link from "next/link";
import { Mark } from "@/components/Mark";
import { LEGAL_PAGES } from "@/lib/legal";
import { FOOTER_LINKS, OPEN_SOURCE, STUDIO } from "@/lib/site/links";
import { SiteArt } from "./SiteArt";
import { RequestAccess } from "./RequestAccess";

/**
 * The close and the footer (Task 29; redesign Task 9), on every marketing page: the site's one ink band. It wears
 * data-theme="dark", so its buttons, fields and the drawing flip with the app's own dark tokens. The close line with
 * the main call to action and the hand-off drawing, then the wordmark and the site's links. A self-hosted server takes
 * requests here instead (#request).
 */
export function SiteFooter({ hosted }: { hosted: boolean }) {
  return (
    <footer className="close" data-theme="dark" id={hosted ? undefined : "request"} aria-labelledby="close-h">
      <div className="frame">
        <div className="close__in">
          <div className="close__copy">
            <h2 className="h2" id="close-h">
              Your agents, supervised.
              <br />
              Your lessons, remembered.
            </h2>
            <p className="lede">Create a key for the projects an agent may touch, add one line to its config, and it shows up in Now on its first call.</p>
            <div className="close__act">
              {hosted ? (
                <a className="btn primary lg" href="/signup">
                  Start free
                </a>
              ) : (
                <RequestAccess variant="cta" />
              )}
              <a className="btn lg" href="/docs/agents">
                Connect an agent
              </a>
            </div>
          </div>
          <SiteArt name="handoff" className="close__art" alt="" />
        </div>
        <div className="foot">
          <div className="foot__brand">
            <span className="word" aria-hidden="true">
              <Mark size={20} />
              <span>Jade</span>
            </span>
            <span>Tell it once. It keeps every project on track.</span>
          </div>
          <nav className="foot__links" aria-label="Footer">
            {FOOTER_LINKS.map((l) =>
              l.href.startsWith("/docs") || l.href.endsWith(".txt") ? (
                <a key={l.href} href={l.href}>
                  {l.label}
                </a>
              ) : (
                <Link key={l.href} href={l.href}>
                  {l.label}
                </Link>
              ),
            )}
            <a className="by" href={STUDIO.href}>
              {STUDIO.label}
            </a>
          </nav>
        </div>
        <div className="foot__oss">
          <span>Open source</span>
          <nav className="foot__links" aria-label="Open source">
            {OPEN_SOURCE.flatMap((o) => [
              <a key={`${o.label}-gh`} href={o.repo} rel="noopener">
                {o.label} on GitHub
              </a>,
              ...(o.npm
                ? [
                    <a key={`${o.label}-npm`} href={o.npm} rel="noopener">
                      {o.label} on npm
                    </a>,
                  ]
                : []),
            ])}
          </nav>
        </div>
        <div className="foot__legal">
          <nav className="foot__links" aria-label="Legal">
            {LEGAL_PAGES.map((l) => (
              <Link key={l.href} href={l.href}>
                {l.label}
              </Link>
            ))}
          </nav>
        </div>
      </div>
    </footer>
  );
}
