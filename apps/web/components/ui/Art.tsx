import u from "./ui.module.css";

export type ArtName = "lease" | "memory" | "handoff" | "checkpoint";

/**
 * One of the four drawings (docs/design/redesign-2026-12/mockups/art): WebP with a PNG fallback, the `-tight` crop in
 * the product. They sit on a pure white ground, so `multiply` drops them onto any light surface; dark mode inverts them
 * and turns the hue back, which keeps the jade (ui.module.css `.art`). Decorative: empty alt.
 */
export function Art({ name, tight = true, width = 220, className }: { name: ArtName; tight?: boolean; width?: number; className?: string }) {
  const file = `/art/${name}${tight ? "-tight" : ""}`;
  return (
    <picture>
      <source type="image/webp" srcSet={`${file}.webp`} />
      <img src={`${file}.png`} alt="" width={width} height={Math.round((width * 3) / 4)} className={`${u.art} ${u.fadein} ${className ?? ""}`} decoding="async" draggable={false} />
    </picture>
  );
}

/** An empty state: one drawing, one line, one sentence, and its action. */
export function EmptyState({ art, title, children, action, testId }: { art: ArtName; title: string; children?: React.ReactNode; action?: React.ReactNode; testId?: string }) {
  return (
    <div className={u.empty} data-testid={testId}>
      <Art name={art} />
      <p className={u.emptyTitle}>{title}</p>
      {children && <p className={u.emptyText}>{children}</p>}
      {action && <div className={u.emptyAct}>{action}</div>}
    </div>
  );
}
