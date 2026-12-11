import { JADECTL, PLUGIN, STUDIO } from "./links";
import { absUrl, SITE_NAME, SITE_URL } from "./seo";

/**
 * Structured data (schema.org JSON-LD) for the public site (Task 36). Facts only: the product, its plans in INR, the
 * organisation, and the questions, steps and breadcrumbs already on the page. No ratings, reviews or counts.
 */

export type JsonLd = Record<string, unknown>;

const CONTEXT = "https://schema.org";

/** The hosted plans (Task 27). Razorpay's plans hold the live prices; these are the ones set today. */
export const PLANS = [
  { name: "Free", price: 0, unit: null, description: "One person, 3 active projects, 2 active agent keys, 7 days of agent-run history." },
  { name: "Pro", price: 999, unit: "month", description: "One person with no limits: unlimited projects, agent keys and history." },
  { name: "Team", price: 799, unit: "seat a month", description: "Per seat (owners and members, at least 2). Viewers are free. Unlimited projects, agent keys and history." },
] as const;

/** The founder price, for the first 10 workspaces that pay, for life. */
export const FOUNDER_PRICE = 499;

export function softwareApplication(): JsonLd {
  return {
    "@context": CONTEXT,
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    url: SITE_URL,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Web",
    sameAs: [JADECTL.repo, JADECTL.npm, PLUGIN.repo],
    description:
      "Mission control for coding agents: one task queue across repos, claims with leases, project memory people approve, checkpoints any agent can resume from, and one screen to supervise every agent. Agents connect over MCP or REST.",
    offers: PLANS.map((p) => ({
      "@type": "Offer",
      name: p.name,
      price: p.price.toFixed(2),
      priceCurrency: "INR",
      description: p.description,
      url: absUrl("/pricing"),
      ...(p.unit
        ? { priceSpecification: { "@type": "UnitPriceSpecification", price: p.price.toFixed(2), priceCurrency: "INR", unitText: p.unit, billingDuration: "P1M" } }
        : {}),
    })),
  };
}

/**
 * The founder appears only as the footer's credit does (Task 28): the first name from "Built by …", linking to the
 * studio page. banned.ts allows exactly this serialisation and nothing else.
 */
export const FOUNDER = { "@type": "Person", name: STUDIO.label.replace(/^Built by /, ""), url: STUDIO.href } as const;

export function organization(): JsonLd {
  return {
    "@context": CONTEXT,
    "@type": "Organization",
    name: SITE_NAME,
    url: SITE_URL,
    logo: absUrl("/icon.svg"),
    founder: FOUNDER,
    sameAs: [JADECTL.repo, JADECTL.npm, PLUGIN.repo],
  };
}

export function faqPage(items: { q: string; a: string }[]): JsonLd {
  return {
    "@context": CONTEXT,
    "@type": "FAQPage",
    mainEntity: items.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
  };
}

export function howTo({ name, description, steps }: { name: string; description: string; steps: { name?: string; text: string; url?: string }[] }): JsonLd {
  return {
    "@context": CONTEXT,
    "@type": "HowTo",
    name,
    description,
    step: steps.map((s, i) => ({ "@type": "HowToStep", position: i + 1, ...(s.name ? { name: s.name } : {}), text: s.text, ...(s.url ? { url: s.url } : {}) })),
  };
}

/** Home › … › this page, each with its absolute address. */
export function breadcrumbs(items: { name: string; path: string }[]): JsonLd {
  return {
    "@context": CONTEXT,
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: absUrl(it.path) })),
  };
}

export function article({ path, title, description }: { path: string; title: string; description: string }): JsonLd {
  return {
    "@context": CONTEXT,
    "@type": "TechArticle",
    headline: title,
    description,
    url: absUrl(path),
    mainEntityOfPage: absUrl(path),
    publisher: { "@type": "Organization", name: SITE_NAME, url: SITE_URL },
    about: { "@type": "SoftwareApplication", name: SITE_NAME, url: SITE_URL },
  };
}

/** For a <script type="application/ld+json">: JSON with "<" escaped, so no text can close the script element. */
export function jsonLdString(data: JsonLd | JsonLd[]): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
