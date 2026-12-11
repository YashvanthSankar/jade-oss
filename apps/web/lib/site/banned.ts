/**
 * Real projects, people and work that must never appear on the public site: checked over the landing's source
 * (lib/site/realData.test.ts), the docs (lib/docs/docs.test.ts) and the server HTML and live DOM (e2e).
 *
 * The list itself is private to whoever runs a server, so it is not kept in this repository. Put your own terms in
 * JADE_BANNED_TERMS (comma-separated regular-expression fragments, matched case-insensitively), for example
 *   JADE_BANNED_TERMS='Acme Corp,\bACM-\d,internal-client-id'
 * Short terms should carry word boundaries (\b), so build hashes in asset URLs don't trip them. The founder's name
 * guard below is always on; the footer's studio credit is the one allowed use of it.
 */
const BUILTIN_TERMS = ["Yashvanth"];

export function envTerms(env: Record<string, string | undefined> = process.env): string[] {
  return (env.JADE_BANNED_TERMS ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

export const BANNED_TERMS = [...BUILTIN_TERMS, ...envTerms()];

/** One case-insensitive, global pattern for a list of terms. */
export const compileBanned = (terms: readonly string[]) => new RegExp(terms.join("|"), "gi");
export const BANNED = compileBanned(BANNED_TERMS);

/**
 * Server names and addresses that must never appear in the docs, llms.txt or the site: throwaway DNS names that embed
 * an IP address, plus your own (JADE_BANNED_HOSTS, comma-separated plain strings, e.g. an ssh alias or the server IP).
 */
export const BANNED_HOSTS = [
  "sslip.io",
  "nip.io",
  ...(process.env.JADE_BANNED_HOSTS ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean),
];

/**
 * The one allowed mention: the footer's studio credit, exactly as written (lib/site/links.ts). Any other use of the
 * name, in any case, is still caught. The second is the same credit in the home page's structured data
 * (lib/site/schema.ts): the organisation's founder, by first name, linking to the same page.
 */
const FOUNDER_LD = '"founder":{"@type":"Person","name":"Yashvanth","url":"https://yup.fyi"}';
/** The structured data appears twice in the server HTML: as the script, and escaped (\") inside React's payload. */
/** jadectl's public repository (MIT): the site, llms.txt and the structured data link to it, so its exact address is allowed. */
const JADECTL_REPO = "https://github.com/YashvanthSankar/jadectl";
/** The Claude Code plugin's public repository (MIT): linked from the footer, docs, llms.txt and the structured data. */
const PLUGIN_REPO = "https://github.com/YashvanthSankar/jade-plugin";
/** The install command addresses the marketplace as owner/repo (and syntax highlighting splits the command into tokens), so the plugin repo's owner/repo path is allowed. */
const PLUGIN_ADD = "YashvanthSankar/jade-plugin";
export const ALLOWED_PHRASES = ["Built by Yashvanth", FOUNDER_LD, FOUNDER_LD.replaceAll('"', '\\"'), JADECTL_REPO, PLUGIN_REPO, PLUGIN_ADD];

/** Every banned match in `text`, with a little context, for a readable failure. */
export function bannedHits(text: string, pattern: RegExp = BANNED): string[] {
  const clean = ALLOWED_PHRASES.reduce((t, p) => t.split(p).join("Built by the founder"), text);
  return [...clean.matchAll(pattern)].map((m) => `${m[0]} … ${clean.slice(Math.max(0, m.index - 30), m.index + 40).replace(/\s+/g, " ")}`);
}
