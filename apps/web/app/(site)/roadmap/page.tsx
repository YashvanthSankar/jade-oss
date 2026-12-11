import { ArticlePage } from "@/components/site/ArticlePage";
import { JsonLd } from "@/components/site/JsonLd";
import { siteMeta } from "@/lib/site/pages";
import { breadcrumbs } from "@/lib/site/schema";
import { loadMarkdownPage } from "@/lib/site/trust";

export const metadata = siteMeta("/roadmap");

/** /roadmap (Task 36): what is live, then what comes next, clearly apart. Nothing planned is described as available. */
export default function RoadmapPage() {
  return (
    <>
      <JsonLd
        data={breadcrumbs([
          { name: "Jade", path: "/" },
          { name: "Roadmap", path: "/roadmap" },
        ])}
      />
      <ArticlePage page={loadMarkdownPage("pages/roadmap")} eyebrow="Roadmap" name="roadmap" />
    </>
  );
}
