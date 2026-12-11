import { Cal_Sans } from "next/font/google";

/**
 * The app's display face (founder, 2026-12-10, after liquidglass.onemorethink.dev): Cal Sans 400 (OFL), downloaded by
 * next/font at build time and served from this app. It is used ONLY for page titles, empty-state headlines and the run
 * title (`--font-display`); everything else is Geist and Geist Mono.
 */
// next/font has no metrics for Cal Sans, so no size-adjusted fallback: titles have a fixed line height, so a swap moves nothing vertically.
export const calSans = Cal_Sans({ subsets: ["latin"], weight: "400", variable: "--font-cal", display: "swap", adjustFontFallback: false, fallback: ["system-ui", "sans-serif"] });
