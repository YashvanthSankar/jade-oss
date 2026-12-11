import { ImageResponse } from "next/og";

/**
 * The site's share cards (Task 29; redesign Task 9): the mark and wordmark with the kicker on the ground, then the page's
 * headline in ink. One jade lease arc, nothing else coloured. Drawn with the image renderer's own font (no font fetch at
 * build or run time).
 */

export const OG_SIZE = { width: 1200, height: 630 };

export function ogCard({ kicker, title }: { kicker: string; title: string }) {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "64px 72px", background: "#f4f2ee", color: "#16130f" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 40, fontWeight: 600, letterSpacing: -1.2 }}>
            <svg width="40" height="40" viewBox="0 0 22 22" fill="none" stroke="#16130f" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M16.06 7.5A7 7 0 1 1 11.81 4.24" />
              <path d="M6.8 11.2l3 3L19 4.2" />
            </svg>
            Jade
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 20, color: "#5f5a52", letterSpacing: 1.6, textTransform: "uppercase" }}>
            <div style={{ width: 10, height: 10, borderRadius: 5, background: "#128a62" }} />
            {kicker}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 48 }}>
          <div style={{ display: "flex", fontSize: 84, fontWeight: 600, letterSpacing: -3.2, lineHeight: 1.02, maxWidth: 900 }}>{title}</div>
          <svg width="132" height="132" viewBox="0 0 132 132" fill="none">
            <circle cx="66" cy="66" r="56" stroke="#e6e2db" strokeWidth="8" />
            <path d="M66 10a56 56 0 1 1-52.6 36.8" stroke="#128a62" strokeWidth="8" strokeLinecap="round" />
          </svg>
        </div>
      </div>
    ),
    OG_SIZE,
  );
}
