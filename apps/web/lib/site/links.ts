/**
 * The public site's navigation (Task 29): the four product pages, the footer's links and the calls to action, shared by
 * the header, the footer and the pages. "Built by" is the one place the founder's first name appears on the public site;
 * it links to the studio page. No email address, anywhere.
 */

export interface Product {
  href: string;
  /** The menu's name for it. */
  label: string;
  /** Its number on the site. */
  num: string;
  /** The pain, in the words of the page's headline. */
  pain: string;
}

export const PRODUCTS: Product[] = [
  { href: "/product/claims", label: "Claims", num: "01", pain: "Two agents grabbed the same task." },
  { href: "/product/memory", label: "Memory", num: "02", pain: "It repeated a mistake you fixed last week." },
  { href: "/product/handoff", label: "Handoff", num: "03", pain: "The session ran out. The work didn’t." },
  { href: "/product/mission-control", label: "Mission control", num: "04", pain: "Every agent. One screen. Your call." },
];

export const FOOTER_LINKS: { href: string; label: string }[] = [
  ...PRODUCTS.map((p) => ({ href: p.href, label: p.label })),
  { href: "/pricing", label: "Pricing" },
  { href: "/docs", label: "Docs" },
  { href: "/guides", label: "Guides" },
  { href: "/compare", label: "Compare" },
  { href: "/roadmap", label: "Roadmap" },
  { href: "/security", label: "Security" },
  { href: "/status", label: "Status" },
  { href: "/docs/changelog", label: "Changelog" },
  { href: "/llms.txt", label: "llms.txt" },
];

export const STUDIO = { href: "https://yup.fyi", label: "Built by Yashvanth" } as const;

/** The main call to action, by mode: anyone may start on the hosted service; a self-hosted server takes requests. */
export const primaryAction = (hosted: boolean) => (hosted ? { href: "/signup", label: "Start free" } : { href: "/#request", label: "Request access" });
export const signInHref = (hosted: boolean) => (hosted ? "/signin" : "/login");

/** This server's own address, for the install command: SITE_ORIGIN at build (infra passes https://$JADE_HOST). */
export function siteOrigin(env: Record<string, string | undefined> = process.env): string {
  return (env.SITE_ORIGIN || "https://jade.yup.fyi").replace(/\/+$/, "");
}

/** The one line that connects Claude Code to this Jade. */
export const installCommand = (origin: string) => `claude mcp add --transport http jade ${origin}/mcp --header "Authorization: Bearer $JADE_KEY"`;

/** jadectl (Task 35), Jade's open-source command line: on npm, with its public MIT repo. */
export const JADECTL = {
  npm: "https://www.npmjs.com/package/jadectl",
  repo: "https://github.com/YashvanthSankar/jadectl",
} as const;

/** The Claude Code plugin: public, MIT, on GitHub (no npm package). Installed through Claude Code's own marketplace. */
export const PLUGIN = {
  repo: "https://github.com/YashvanthSankar/jade-plugin",
  version: "0.1.1",
  addCommand: "claude plugin marketplace add YashvanthSankar/jade-plugin",
  installCommand: "claude plugin install jade@jade",
  uninstallCommand: "claude plugin uninstall jade",
} as const;

export const GITHUB_URL = JADECTL.repo;

/** What is open source, for the footer and setup section: jadectl (GitHub and npm) and the Claude Code plugin (GitHub). */
export const OPEN_SOURCE: readonly { label: string; desc: string; repo: string; npm?: string }[] = [
  { label: "jadectl", desc: "CLI: npx jadectl connect", repo: JADECTL.repo, npm: JADECTL.npm },
  { label: "Claude Code plugin", desc: "Session briefs and checkpoints, automatically", repo: PLUGIN.repo },
];
