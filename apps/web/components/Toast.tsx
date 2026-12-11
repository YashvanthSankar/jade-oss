"use client";

import { useEffect, useRef, useState } from "react";
import { useUi, ui } from "@/lib/ui";
import s from "./tasks.module.css";

const SHOW_MS = 4200;
/** A new toast's buttons ignore the pointer this long, so a double click can't hit the next button. */
const ARM_MS = 300;

/** The one toast at the bottom: what just happened, with Undo (or a choice). Pauses while hovered. */
export function Toast() {
  const toast = useUi((u) => u.toast);
  const [hover, setHover] = useState(false);
  // Keep the last toast's content while it fades out.
  const last = useRef(toast);
  if (toast) last.current = toast;
  const shown = toast ?? last.current;

  const [armed, setArmed] = useState<number | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setArmed(toast.id), ARM_MS);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!toast || toast.sticky || hover) return;
    const t = setTimeout(() => ui.getState().hideToast(toast.id), SHOW_MS);
    return () => clearTimeout(t);
  }, [toast, hover]);

  return (
    <div
      className={`${s.toast} ${toast ? s.on : ""} ${shown?.tone === "error" ? s.error : ""}`}
      role="status"
      aria-live="polite"
      data-testid="toast"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      {shown && (
        <>
          <span className={s.msg}>
            {shown.lead}
            {shown.ref && (
              <>
                {" "}
                <span className="mono">{shown.ref}</span>
              </>
            )}
            {shown.tail}
          </span>
          {!!shown.actions?.length && (
            <span className={s.acts}>
              {shown.actions.map((a) => (
                <button key={a.label} onClick={a.run} tabIndex={toast ? 0 : -1} style={armed === toast?.id ? undefined : { pointerEvents: "none" }}>
                  {a.label}
                </button>
              ))}
            </span>
          )}
        </>
      )}
    </div>
  );
}
