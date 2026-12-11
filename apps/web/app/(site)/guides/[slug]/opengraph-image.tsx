import { GUIDES, guideBySlug } from "@/lib/site/pages";
import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "A Jade guide to running coding agents.";
export const size = OG_SIZE;
export const contentType = "image/png";

export function generateStaticParams() {
  return GUIDES.map((g) => ({ slug: g.slug }));
}

export default async function OpengraphImage({ params }: { params: Promise<{ slug: string }> }) {
  const g = guideBySlug((await params).slug);
  return ogCard({ kicker: "Guide", title: g?.title ?? "Guides" });
}
