import type { MetadataRoute } from "next";
import { absUrl } from "@/lib/site/seo";

/**
 * The signed-in app and the sign-in pages: no use to a search engine or an assistant, so crawlers are asked to stay out.
 * (They are behind a session anyway.) Prefixes, so /settings/account, /p/ORB and /agents/runs/… are covered too.
 */
export const PRIVATE_PATHS = [
  "/api/",
  "/now",
  "/inbox",
  "/agents",
  "/tasks",
  "/trash",
  "/p/",
  "/settings",
  "/connect",
  "/login",
  "/signin",
  "/signup",
  "/setup",
  "/onboarding",
  "/invite/",
] as const;

/** AI crawlers, named so it is plain they are welcome on the public pages. */
export const AI_CRAWLERS = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-User", "Claude-SearchBot", "PerplexityBot", "Google-Extended", "CCBot", "Applebot-Extended"] as const;

/** /robots.txt (Task 36): every public page open to every crawler, AI crawlers included; the app closed. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: [...PRIVATE_PATHS] },
      { userAgent: [...AI_CRAWLERS], allow: "/", disallow: [...PRIVATE_PATHS] },
    ],
    sitemap: absUrl("/sitemap.xml"),
  };
}
