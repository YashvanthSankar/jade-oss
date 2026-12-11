import type { Viewport } from "next";
import { Reveal } from "@/components/site/Reveal";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteHeader } from "@/components/site/SiteHeader";
import { SiteLight } from "@/components/site/SiteLight";
import { siteHosted } from "@/lib/site/hosted";
import "./site.css";

/** Light only (Ruling 49): the ground's colour and a light color-scheme, whatever the app is set to. */
export const viewport: Viewport = { themeColor: "#f4f2ee", colorScheme: "light" };

// Before first paint: entrances may start hidden, because script will reveal them (site.css, .site-js).
const JS_FLAG = "document.documentElement.classList.add('site-js')";

/**
 * The marketing site (Task 29; redesign Task 9): home, the four product pages, pricing, security, status, the legal pages
 * and the docs, with one header and one footer, on the app's own tokens (globals.css). Light only, whatever theme the
 * app is set to; the footer's ink band wears data-theme="dark" so its parts flip with the same tokens. Hosted
 * (JADE_HOSTED) offers Start free; a self-hosted server offers Request access.
 */
export default function SiteLayout({ children }: { children: React.ReactNode }) {
  const hosted = siteHosted();
  return (
    <div className="site">
      <script dangerouslySetInnerHTML={{ __html: JS_FLAG }} />
      <SiteLight />
      <a href="#main" className="skip">
        Skip to content
      </a>
      <SiteHeader hosted={hosted} />
      <main id="main">{children}</main>
      <SiteFooter hosted={hosted} />
      <Reveal />
    </div>
  );
}
