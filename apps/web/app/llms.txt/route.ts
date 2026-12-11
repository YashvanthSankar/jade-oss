import { llmsTxt } from "@/lib/docs/content";
import { publicOrigin } from "@/lib/docs/origin";

/** /llms.txt (llmstxt.org): the docs index for AI agents, with absolute links on this Jade's own address. */
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return new Response(llmsTxt(publicOrigin(req)), {
    headers: { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "public, max-age=300" },
  });
}
