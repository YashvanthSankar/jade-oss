/** Shared by the root layout (server) and the theme hook (client). */
export const THEME_KEY = "jade-theme";

/**
 * The public site ("/", /docs, the product pages, and /pricing, /security and /status) is light only (Ruling 49): the
 * theme never applies there. Nor on the sign-in screens (signin, signup, login, setup, onboarding, invites; Task 30),
 * which wear the site's look.
 * Kept as source text so the inline script below and the client share one rule.
 */
export const SITE_PATH_SOURCE = "^/(?:docs(?:/.*)?|product/[^/]+|pricing|security|terms|privacy|refunds|contact|shipping|status|signin|signup|login|setup|onboarding|invite/[^/]+)?/?$";
export const isSitePath = (pathname: string) => new RegExp(SITE_PATH_SOURCE).test(pathname);

/**
 * Runs before first paint (inlined in <head>): a stored choice wins, otherwise the OS setting.
 * With no stored choice the page also follows later OS changes. On the public site it does nothing.
 */
export const THEME_SCRIPT = `(function(){try{var k=${JSON.stringify(THEME_KEY)},d=document.documentElement,m=window.matchMedia('(prefers-color-scheme: dark)');if(new RegExp(${JSON.stringify(SITE_PATH_SOURCE)}).test(location.pathname)){d.removeAttribute('data-theme');return;}function a(){var s=localStorage.getItem(k);var t=s==='dark'||s==='light'?s:(m.matches?'dark':'light');if(t==='dark')d.setAttribute('data-theme','dark');else d.removeAttribute('data-theme');}a();m.addEventListener('change',function(){if(!localStorage.getItem(k))a();});}catch(e){}})();`;

/** Applies the stored (or OS) theme, as the inline script does: used when leaving the light-only site. */
export function applyStoredTheme() {
  try {
    const s = localStorage.getItem(THEME_KEY);
    const dark = s === "dark" || (s !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
    if (dark) document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
  } catch {
    // storage unavailable: leave the page as it is
  }
}
