import { llmsFullTxt } from "@/lib/docs/content";
import { publicOrigin } from "@/lib/docs/origin";

/** /llms-full.txt: every docs page as Markdown in one file. */
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return new Response(llmsFullTxt(publicOrigin(req)), {
    headers: { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "public, max-age=300" },
  });
}
