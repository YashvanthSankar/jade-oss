import { readDoc } from "@/lib/docs/content";
import { DOCS, docBySlug } from "@/lib/docs/manifest";

/** Each docs page as raw Markdown. next.config rewrites /docs/<slug>.md here. Prerendered at build. */
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return DOCS.map((d) => ({ slug: d.slug }));
}

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!docBySlug(slug)) return new Response("Not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(readDoc(slug), {
    headers: { "content-type": "text/markdown; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "public, max-age=300" },
  });
}
