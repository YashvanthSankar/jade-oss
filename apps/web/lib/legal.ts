/**
 * The operator's details for the legal pages (terms, privacy, refunds, contact, delivery). One place: every legal
 * page reads from here. The values come from the environment at build time (the web image gets them as build args),
 * so each server shows its own operator. The defaults are placeholders: a server that sells anything must set them.
 *
 *   JADE_LEGAL_NAME      the person or company that runs this server
 *   JADE_LEGAL_EMAIL     the contact address shown on the legal and contact pages (nowhere else on the site)
 *   JADE_LEGAL_CITY      city and region, also the courts named in the terms
 *   JADE_LEGAL_COUNTRY   country, also the governing law named in the terms
 *   JADE_LEGAL_UPDATED   the "Last updated" date on every legal page
 *   SITE_ORIGIN          this server's public origin (https://<JADE_HOST>)
 */
const env = (name: string, fallback: string) => process.env[name]?.trim() || fallback;

export const LEGAL = {
  name: env("JADE_LEGAL_NAME", "The operator of this server"),
  brand: "Jade",
  email: env("JADE_LEGAL_EMAIL", "legal@example.com"),
  country: env("JADE_LEGAL_COUNTRY", "the operator's country"),
  city: env("JADE_LEGAL_CITY", "the operator's city"),
} as const;

export const LEGAL_UPDATED = env("JADE_LEGAL_UPDATED", "10 December 2026");
export const SITE_URL = env("SITE_ORIGIN", "https://jade.example.com").replace(/\/+$/, "");

export const LEGAL_PAGES = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/refunds", label: "Refunds" },
  { href: "/contact", label: "Contact" },
] as const;

/** Every legal route, including delivery. These pages may name the operator and show the email (see banned.ts guard). */
export const LEGAL_ROUTES = ["/terms", "/privacy", "/refunds", "/contact", "/shipping"] as const;
