import type { MetadataRoute } from "next";
import { DOCS, docHref } from "@/lib/docs/manifest";
import { SITE_PAGES } from "@/lib/site/pages";
import { absUrl } from "@/lib/site/seo";

/**
 * /sitemap.xml (Task 36): every public page and every docs page, on the site's one address (SITE_URL). Nothing behind a
 * sign-in. No lastModified: the pages carry no reliable dates, and a wrong one is worse than none.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    ...SITE_PAGES.map((p) => ({ url: absUrl(p.path), changeFrequency: p.changeFrequency ?? "weekly", priority: p.priority ?? 0.5 })),
    ...DOCS.map((d) => ({ url: absUrl(docHref(d.slug)), changeFrequency: "weekly" as const, priority: d.slug === "index" ? 0.8 : 0.6 })),
  ];
}
