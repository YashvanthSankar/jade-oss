"use client";

import { Icon } from "./Icon";
import u from "./detail.module.css";

/**
 * The detail side of a list-and-detail screen (mockups/inbox.html): a scrolling body and a Raycast-style action bar
 * at the bottom (context on the left, actions with their keys on the right, the primary last). On a phone it is a full
 * screen with Back at the top. The body re-keys per item so each one arrives with a short rise (transform, opacity).
 */
export function DetailPane({
  itemKey,
  back,
  onBack,
  barLeft,
  actions,
  children,
  label,
}: {
  itemKey: string;
  back: string;
  onBack: () => void;
  barLeft?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  label: string;
}) {
  return (
    <section className={u.detail} aria-label={label}>
      <div className={u.scroll} key={itemKey}>
        <div className={u.inner}>
          <button type="button" className={u.back} onClick={onBack}>
            <Icon name="back" size={18} />
            {back}
          </button>
          {children}
        </div>
      </div>
      {actions && (
        <div className={u.bar}>
          <span className={u.barLeft}>{barLeft}</span>
          {actions}
        </div>
      )}
    </section>
  );
}

export const BarSep = () => <span className={u.sep} aria-hidden />;
