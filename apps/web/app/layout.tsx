import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata, Viewport } from "next";
import { THEME_SCRIPT } from "@/lib/theme-script";
import { calSans } from "./fonts";
import "./globals.css";

/**
 * Cal Sans (OFL, 400 only) for display headlines: the site's h1/h2, docs page titles, sign-in titles and the app's page
 * titles. Downloaded by next/font at build time and served from this app, with a size-adjusted fallback (no layout shift).
 */

export const metadata: Metadata = {
  // Absolute URLs for the OG and Twitter images. "/" is prerendered at build time, so the site's origin is
  // a build input (infra passes SITE_ORIGIN=https://$JADE_HOST); no headers(), which would make "/" dynamic.
  metadataBase: new URL(process.env.SITE_ORIGIN ?? "http://localhost:3000"),
  title: { default: "Jade", template: "Jade · %s" },
  description: "Mission control for your coding agents.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f2ee" },
    { media: "(prefers-color-scheme: dark)", color: "#121110" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} ${calSans.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {/* For agents and crawlers (Task 36): the docs index as llms.txt, and the REST API's description (RFC 8631). */}
        <link rel="alternate" type="text/plain" title="llms.txt" href="/llms.txt" />
        <link rel="service-desc" type="application/json" title="OpenAPI" href="/openapi.json" />
      </head>
      <body>{children}</body>
    </html>
  );
}
