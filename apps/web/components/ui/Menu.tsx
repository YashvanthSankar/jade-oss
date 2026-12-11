"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ESC_RANK, useEscapeLayer } from "@/lib/escape";
import { Icon, type IconName } from "./Icon";
import u from "./ui.module.css";

/**
 * A menu behind a button (mockups/jade.css "menus"): it rises 3 px and fades in (160 ms), the first item takes focus,
 * ↑/↓ move, Home/End jump, Esc closes it alone (lib/escape.ts) and gives focus back to the button, a click outside or
 * Tab closes it. Items close the menu when they run.
 */
export function MenuButton({
  label,
  trigger,
  className = "btn",
  children,
  align = "right",
  up = false,
  disabled,
  testId,
}: {
  /** The button's accessible name (and the menu's). */
  label: string;
  /** What the button shows; defaults to the ⋯ icon. */
  trigger?: React.ReactNode;
  className?: string;
  children: (close: () => void) => React.ReactNode;
  align?: "left" | "right";
  up?: boolean;
  disabled?: boolean;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = (focus = false) => {
    setOpen(false);
    if (focus) btn.current?.focus({ preventScroll: true });
  };
  useEscapeLayer(open, ESC_RANK.menu, () => close(true));
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const onKey = (e: React.KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => items[(i + items.length) % items.length]?.focus();
    const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
    if (to !== null) {
      e.preventDefault();
      go(to);
    } else if (e.key === "Tab") setOpen(false);
    // Letters stay inside the menu: no page shortcut fires behind it. (Esc goes on to lib/escape.ts.)
    else if (e.key !== "Escape") e.stopPropagation();
  };

  return (
    <span className={u.pop} ref={wrap} data-testid={testId}>
      <button
        ref={btn}
        type="button"
        className={className}
        aria-label={trigger ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        {trigger ?? <Icon name="more" />}
      </button>
      {open && (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={label}
          className={`${u.menu} ${align === "left" ? u.left : ""} ${up ? u.up : ""}`}
          onKeyDown={onKey}
          onClick={(e) => e.stopPropagation()}
        >
          {children(() => close(true))}
        </div>
      )}
    </span>
  );
}

export function MenuItem({
  icon,
  children,
  right,
  danger,
  disabled,
  onSelect,
  close,
}: {
  icon?: IconName | React.ReactNode;
  children: React.ReactNode;
  right?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
  close: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={`${u.mi} ${danger ? u.danger : ""}`}
      disabled={disabled}
      onClick={() => {
        close();
        onSelect();
      }}
    >
      {typeof icon === "string" ? <Icon name={icon as IconName} /> : icon}
      <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{children}</span>
      {right !== undefined && <span className={u.r}>{right}</span>}
    </button>
  );
}

export const MenuHead = ({ children }: { children: React.ReactNode }) => <div className={u.mh}>{children}</div>;
export const MenuSep = () => <hr className={u.sep} />;

/**
 * A confirm dialog (mockups "Undo this run?"): Esc and the scrim cancel, Tab stays inside, the primary action has
 * focus. `danger` paints the primary red.
 */
export function ConfirmDialog({
  title,
  children,
  confirm,
  cancel = "Cancel",
  danger,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: React.ReactNode;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const tid = useId();
  const bid = useId();
  useEscapeLayer(true, ESC_RANK.dialog, () => !busy && onCancel());
  useEffect(() => {
    box.current?.querySelector<HTMLButtonElement>("[data-primary]")?.focus();
  }, []);
  return (
    <div
      className={u.scrim}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        ref={box}
        className={u.dlg}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={tid}
        aria-describedby={bid}
        onKeyDown={(e) => {
          if (e.key !== "Escape") e.stopPropagation();
          if (e.key !== "Tab") return;
          const items = [...(box.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? [])];
          const first = items[0];
          const last = items[items.length - 1];
          const wrapTo = e.shiftKey && document.activeElement === first ? last : !e.shiftKey && document.activeElement === last ? first : null;
          if (wrapTo) {
            e.preventDefault();
            wrapTo.focus();
          }
        }}
      >
        <h3 id={tid}>{title}</h3>
        <div id={bid} className={u.dlgBody}>
          {children}
        </div>
        <div className={u.dlgFoot}>
          <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
            {cancel}
          </button>
          <button type="button" className={`btn ${danger ? u.dangerBtn : "primary"}`} data-primary disabled={busy} onClick={onConfirm}>
            {confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
