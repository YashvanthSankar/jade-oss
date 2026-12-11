"use client";

import { useEffect, useRef } from "react";
import { askSheet, useAskSheet } from "@/lib/askSheet";
import { ESC_RANK, useEscapeLayer } from "@/lib/escape";
import { useMediaQuery, useSheetMoving } from "@/lib/useMotion";
import { useSwipeDismiss } from "@/lib/useSwipeDismiss";
import { ui } from "@/lib/ui";
import { AskJade } from "./AskJade";
import a from "./ask.module.css";

/** Tab and Shift-Tab cycle inside `root` (the modal sheet keeps focus in). */
function trapTab(e: React.KeyboardEvent, root: HTMLElement | null) {
  if (!root) return;
  const items = [...root.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
  if (!items.length) return;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !root.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !root.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

/** Below this width the sheet rises from the bottom over a scrim. Matches ask.module.css. */
export const BOTTOM_SHEET_QUERY = "(max-width: 1023px)";

/**
 * Ask Jade as a sheet (⌘J): a right-side sheet on wide screens (the page stays live beside it), a bottom sheet on
 * phones and tablets. Mounted once in the app layout and never unmounted, so the conversation survives route changes.
 * ⌘J (Ctrl-J) opens and closes it, Esc closes it, and focus goes back where it was.
 */
export default function AskSheet() {
  const open = useAskSheet((x) => x.open);
  const moving = useSheetMoving(open);
  // Below 1024 px: a modal bottom sheet (dialog, focus kept inside, the page behind inert; Shell.tsx). From 1024 px: a
  // non-modal side panel beside a live page, labelled as a complementary region.
  const modal = useMediaQuery(BOTTOM_SHEET_QUERY);
  const hide = () => askSheet.getState().hide();
  // A swipe down on the header puts the bottom sheet away (Ruling 39).
  const sheet = useSwipeDismiss<HTMLElement>({ axis: "down", handle: `.${a.head}`, active: () => open && window.matchMedia(BOTTOM_SHEET_QUERY).matches, onDismiss: hide });

  // Focus returns to whatever had it before the sheet opened (a row, the ⌘K trigger, the page).
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) {
      const el = document.activeElement;
      opener.current = el instanceof HTMLElement && !sheet.current?.contains(el) ? el : null;
      return;
    }
    const el = opener.current;
    opener.current = null;
    // Only if focus was inside the sheet when it closed (a click elsewhere already moved it on purpose).
    if (el && el.isConnected && (document.activeElement === document.body || sheet.current?.contains(document.activeElement))) el.focus({ preventScroll: true });
  }, [open, sheet]);

  // Esc closes it when it is the topmost layer (below ⌘K, menus and the drawer).
  useEscapeLayer(open, ESC_RANK.ask, hide);

  // ⌘J / Ctrl-J everywhere in the app (also while typing: it is a chord).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "j") {
        const u = ui.getState();
        // The New project dialog and a Board drag keep their keys.
        if (u.newProject || u.dragging) return;
        e.preventDefault();
        if (u.palette) u.setPalette(null);
        askSheet.getState().toggle();
        return;
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <div className={`${a.scrim} ${open ? a.open : ""}`} onClick={hide} aria-hidden />
      <section
        ref={sheet}
        className={`${a.sheet} ${open ? a.open : ""} ${moving ? a.moving : ""}`}
        role={modal ? "dialog" : "complementary"}
        aria-modal={modal && open ? true : undefined}
        aria-label="Ask Jade"
        inert={!open}
        data-testid="ask-sheet"
        onKeyDown={(e) => {
          if (modal && e.key === "Tab") trapTab(e, sheet.current);
        }}
      >
        <AskJade open={open} onClose={hide} />
      </section>
    </>
  );
}
