import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArticlePage, Related } from "@/components/site/ArticlePage";
import { JsonLd } from "@/components/site/JsonLd";
import { GUIDES, guideBySlug, guideHref, siteMeta } from "@/lib/site/pages";
import { article, breadcrumbs } from "@/lib/site/schema";
import { loadMarkdownPage } from "@/lib/site/trust";

export const dynamicParams = false;

export function generateStaticParams() {
  return GUIDES.map((g) => ({ slug: g.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const g = guideBySlug((await params).slug);
  return g ? siteMeta(guideHref(g.slug)) : {};
}

/**
 * A guide (Task 36): one question people ask search engines and AI assistants, answered from what Jade really does,
 * with the commands and calls to do it. Content in content/guides/<slug>.md; fictional examples only.
 */
export default async function GuidePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const g = guideBySlug(slug);
  if (!g) notFound();
  const page = loadMarkdownPage(`guides/${slug}`);
  const others = GUIDES.filter((x) => x.slug !== slug);
  return (
    <>
      <JsonLd
        data={[
          article({ path: guideHref(slug), title: g.title, description: g.description }),
          breadcrumbs([
            { name: "Jade", path: "/" },
            { name: "Guides", path: "/guides" },
            { name: g.title, path: guideHref(slug) },
          ]),
        ]}
      />
      <ArticlePage
        page={page}
        eyebrow="Guide"
        name="guide"
        after={
          <Related
            links={[
              ...others.map((o) => ({ href: guideHref(o.slug), title: o.title, text: o.question })),
              { href: "/compare", title: "Jade compared with other tools", text: "Linear, GitHub Issues, Vibe Kanban, Task Master, Beads and Backlog.md: what each is for." },
            ]}
          />
        }
      />
    </>
  );
}
