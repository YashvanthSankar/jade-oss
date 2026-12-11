import type { Metadata } from "next";
import { DocsChrome, type NavSection } from "@/components/docs/DocsChrome";
import { searchIndex } from "@/lib/docs/content";
import { DOCS, SECTIONS, docHref } from "@/lib/docs/manifest";

export const metadata: Metadata = {
  description: "How to use Jade, connect your coding agents, call the API and run it yourself.",
  robots: { index: true, follow: true },
};

/**
 * The public docs (Task 20; Task 30 moved them into the site). Static: every page is prerendered from
 * content/docs/*.md. The site's layout gives them its header, footer, type and light ground (Ruling 49).
 */
export default function DocsLayout({ children }: { children: React.ReactNode }) {
  const nav: NavSection[] = SECTIONS.map((section) => ({
    section,
    pages: DOCS.filter((d) => d.section === section).map((d) => ({ slug: d.slug, href: docHref(d.slug), label: d.nav ?? d.title })),
  }));
  return (
    <DocsChrome nav={nav} index={searchIndex()}>
      {children}
    </DocsChrome>
  );
}
