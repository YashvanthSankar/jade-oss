"use client";

import { bannerFor, useBilling } from "@/lib/billing";
import { useJade } from "@/lib/store";
import t from "./tasks.module.css";

/**
 * The quiet line at the top of the app (Task 27). Owners see it only when a payment failed, or when the workspace is
 * on Free with more than Free includes after a paid plan ended; everyone else only when they are read-only. One line,
 * no colour wash: the same notice the offline line uses.
 */
export function BillingBanner() {
  const billing = useBilling();
  const role = useJade((s) => s.role);
  const b = bannerFor(billing, role);
  if (!b) return null;
  return (
    <p className={t.notice} role="status" data-testid="billing-banner">
      <span>{b.text}</span>
      {b.action && b.href && (
        <a href={b.href} style={{ marginLeft: "auto", color: "var(--text)", fontWeight: 500, textDecoration: "underline", textUnderlineOffset: 3, whiteSpace: "nowrap" }} {...(b.href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
          {b.action}
        </a>
      )}
    </p>
  );
}
