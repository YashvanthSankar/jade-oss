"use client";

import { motion, useIsPresent } from "motion/react";
import { useLayoutEffect, useRef, useState } from "react";
import { useMotionVariants } from "@/lib/useMotion";

/**
 * A key that changes each time `open` turns on, so a dialog reopened while its last copy is still
 * fading out is a fresh one (the old copy finishes leaving, inert).
 */
export function useOpenKey(open: boolean): number {
  const n = useRef(0);
  const was = useRef(false);
  if (open && !was.current) n.current++;
  was.current = open;
  return n.current;
}

/**
 * Puts focus back where it was before the dialog opened, the moment it starts to close (not when the
 * exit animation ends), unless the chosen action already moved it out of the dialog. For dialogs
 * rendered inside AnimatePresence.
 */
export function useFocusReturn(panel: React.RefObject<HTMLElement | null>) {
  // Captured during the first render: before autoFocus moves focus into the dialog.
  const [prev] = useState<Element | null>(() => (typeof document === "undefined" ? null : document.activeElement));
  const present = useIsPresent();
  const done = useRef(false);
  // Only on leaving (always inside AnimatePresence): an unmount cleanup would also run on React's
  // development double-mount and steal focus from the dialog. A layout effect, so the very next key
  // press already finds focus outside the leaving dialog.
  useLayoutEffect(() => {
    if (present || done.current) return;
    done.current = true;
    const active = document.activeElement;
    const inside = !!active && !!panel.current?.contains(active);
    if (active && active !== document.body && !inside) return; // the action moved focus already
    const target = prev as HTMLElement | null;
    if (target?.isConnected && target !== document.body && !panel.current?.contains(target)) target.focus?.({ preventScroll: true });
    // The old focus may be gone or hidden now (a breakpoint changed): then nowhere, not the leaving dialog.
    const now = document.activeElement as HTMLElement | null;
    if (now && panel.current?.contains(now)) now.blur();
  }, [present, panel, prev]);
}

/**
 * The dimmed backdrop and the dialog on it (⌘K, New project): the scrim fades, the panel scales and
 * fades in on the ui spring, and both fade out quickly. Inert while leaving.
 */
export function ModalLayer({ className, onDismiss, children }: { className?: string; onDismiss: () => void; children: React.ReactNode }) {
  const v = useMotionVariants();
  const present = useIsPresent();
  return (
    <motion.div
      className={className}
      initial={v.scrim.initial}
      animate={v.scrim.animate}
      exit={v.scrim.exit}
      inert={!present}
      aria-hidden={present ? undefined : true}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onDismiss();
      }}
    >
      {children}
    </motion.div>
  );
}

/** The dialog's own animation (scale and fade), for a panel inside ModalLayer. */
export function useDialogMotion() {
  const v = useMotionVariants();
  return { initial: v.dialog.initial, animate: v.dialog.animate, exit: v.dialog.exit };
}
