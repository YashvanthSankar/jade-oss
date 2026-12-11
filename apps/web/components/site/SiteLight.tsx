"use client";

import { useEffect } from "react";
import { applyStoredTheme } from "@/lib/theme-script";

/**
 * The public site is light only (Ruling 49). The inline theme script already skips it on a full load; this
 * covers client-side navigation into the site, and puts the app's theme back on the way out.
 */
export function SiteLight() {
  useEffect(() => {
    document.documentElement.removeAttribute("data-theme");
    return () => applyStoredTheme();
  }, []);
  return null;
}
