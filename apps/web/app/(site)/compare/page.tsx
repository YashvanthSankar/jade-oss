import { ArticlePage, Related } from "@/components/site/ArticlePage";
import { JsonLd } from "@/components/site/JsonLd";
import { GUIDES, guideHref, siteMeta, sitePage } from "@/lib/site/pages";
import { article, breadcrumbs, faqPage } from "@/lib/site/schema";
import { faqFromBlocks } from "@/lib/site/faq";
import { loadMarkdownPage } from "@/lib/site/trust";

export const metadata = siteMeta("/compare");

/** /compare (Task 36): what each tool is built for, where Jade differs, and when another tool fits better. No disparagement. */
export default function ComparePage() {
  const page = loadMarkdownPage("pages/compare");
  const meta = sitePage("/compare");
  return (
    <>
      <JsonLd
        data={[
          article({ path: "/compare", title: page.title, description: meta.description }),
          faqPage(faqFromBlocks(page.body, "Questions")),
          breadcrumbs([
            { name: "Jade", path: "/" },
            { name: "Compare", path: "/compare" },
          ]),
        ]}
      />
      <ArticlePage page={page} eyebrow="Compare" name="compare" after={<Related links={GUIDES.map((g) => ({ href: guideHref(g.slug), title: g.title, text: g.question }))} />} />
    </>
  );
}
