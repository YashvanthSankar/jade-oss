"use client";

import { isPlanLimit } from "@/lib/billing";
import { UpgradeLink } from "./UpgradeLink";
import type { Project } from "@jade/core";
import { AnimatePresence, motion } from "motion/react";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { api, type OpsResult } from "@/lib/api";
import { KEY_RE, nextColor, PROJECT_PALETTE, projectErrorText, suggestKey } from "@/lib/command";
import { projectColor } from "@/lib/derive";
import { store, useJade } from "@/lib/store";
import { ui, useUi } from "@/lib/ui";
import { CloseIcon } from "./Icons";
import { ModalLayer, useDialogMotion, useFocusReturn, useOpenKey } from "./Presence";
import c from "./command.module.css";

/** New project (Ruling 32): name, a key suggested from it, a colour from the palette, private for owners. */
export function ProjectDialog() {
  const open = useUi((u) => u.newProject);
  const key = useOpenKey(open);
  return <AnimatePresence>{open && <Dialog key={key} />}</AnimatePresence>;
}

/** Keeps Tab and Shift-Tab inside the dialog. */
function trapTab(e: React.KeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>("input,button,select,textarea,[tabindex]")].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && el.offsetParent !== null,
  );
  if (!items.length) return;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !e.currentTarget.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

function Dialog() {
  const router = useRouter();
  const projects = useJade((s) => s.projects);
  const role = useJade((s) => s.role);
  const taken = useMemo(() => new Set(Object.values(projects).map((p) => p.key)), [projects]);
  const [name, setName] = useState("");
  const [typedKey, setTypedKey] = useState<string | null>(null);
  const [color, setColor] = useState(() => nextColor(Object.values(projects).filter((p) => !p.archivedAt).map((p) => p.color)));
  const [priv, setPriv] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [upgrade, setUpgrade] = useState(false);
  const panel = useRef<HTMLFormElement>(null);
  const dialog = useDialogMotion();
  useFocusReturn(panel);

  const key = typedKey ?? suggestKey(name, taken);
  const keyProblem = !key ? null : !KEY_RE.test(key) ? "2–5 letters or digits, starting with a letter." : taken.has(key) ? `${key} is already used.` : null;
  const valid = name.trim().length > 0 && !!key && !keyProblem;
  const close = () => ui.getState().setNewProject(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<OpsResult>("/projects", { key, name: name.trim(), color, ...(priv ? { private: true } : {}) });
      const p = res.results[0] as Project;
      store.getState().putProjects([p]);
      close();
      router.push(`/p/${p.key}`);
      ui.getState().showToast({ lead: "Created", ref: p.key, tail: ` ${p.name}` });
    } catch (err) {
      setError(projectErrorText(err));
      setUpgrade(isPlanLimit(err));
      setBusy(false);
    }
  }

  return (
    <ModalLayer className={c.scrim} onDismiss={close}>
      <motion.form
        ref={panel}
        {...dialog}
        className={c.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="np-title"
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
          } else if (e.key === "Tab") trapTab(e);
        }}
      >
        <div className={c.head}>
          <h2 id="np-title">New project</h2>
          <button type="button" className="iconbtn" onClick={close} aria-label="Close">
            <CloseIcon />
          </button>
        </div>
        <div className={c.body}>
          <label className={c.field}>
            <span className={c.lbl}>Name</span>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Unsung" maxLength={80} autoComplete="off" />
          </label>
          <div className={c.field}>
            <label className={c.lbl} htmlFor="np-key">
              Key
            </label>
            <div className={c.keyrow}>
              <input
                id="np-key"
                value={key}
                onChange={(e) => setTypedKey(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5))}
                placeholder="UNS"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={!!keyProblem}
                aria-describedby="np-key-note"
              />
              <span id="np-key-note" className={keyProblem ? c.err : c.note}>
                {keyProblem ?? (
                  <>
                    Tasks get refs like <span className="mono">{key || "UNS"}-1</span>
                  </>
                )}
              </span>
            </div>
          </div>
          <div className={c.field}>
            <span className={c.lbl} id="np-colour">
              Colour
            </span>
            <div className={c.swatches} role="radiogroup" aria-labelledby="np-colour">
              {PROJECT_PALETTE.map((p) => (
                <button
                  key={p.hex}
                  type="button"
                  role="radio"
                  aria-checked={color === p.hex}
                  aria-label={p.name}
                  className={c.sw}
                  onClick={() => setColor(p.hex)}
                >
                  <i style={{ background: projectColor(p.hex) }} />
                </button>
              ))}
            </div>
          </div>
          {role === "owner" && (
            <button type="button" className={c.private} role="switch" aria-checked={priv} onClick={() => setPriv((v) => !v)}>
              <span style={{ textAlign: "left" }}>
                <b>Private</b>
                <small>Only you, and members you add, can see it. Agent keys see it only if you give it to them.</small>
              </span>
              <span className={c.switch} data-on={priv} aria-hidden />
            </button>
          )}
          {error && (
            <p className={c.err} role="alert">
              {error}
              <UpgradeLink show={upgrade} />
            </p>
          )}
        </div>
        <div className={c.foot2}>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!valid || busy}>
            {busy ? "Creating…" : "Create project"}
          </button>
        </div>
      </motion.form>
    </ModalLayer>
  );
}
