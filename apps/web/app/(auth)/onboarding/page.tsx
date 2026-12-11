"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AlertIcon } from "@/components/Icons";
import { account, api, ApiError, renameWorkspace } from "@/lib/api";
import { KEY_RE, nextColor, projectErrorText, suggestKey } from "@/lib/command";
import styles from "../auth.module.css";
import { AuthMark } from "@/components/auth/AuthMark";

/**
 * After sign-up (Task 26): name the workspace and make a first project. Both optional ("Skip for now"); no demo
 * data. Owners only; anyone else goes straight to Today.
 */
export default function OnboardingPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [wsName, setWsName] = useState("");
  const [project, setProject] = useState("");
  const [typedKey, setTypedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const key = (typedKey ?? suggestKey(project, new Set(["INB"]))).toUpperCase();

  useEffect(() => {
    document.title = "Jade · Welcome";
    let live = true;
    account()
      .then((me) => {
        if (!live) return;
        if (!me.workspace || me.role !== "owner") return router.replace("/now");
        setWsName(me.workspace.name);
        setReady(true);
      })
      .catch((e) => live && router.replace(e instanceof ApiError && e.status === 401 ? "/signin" : "/now"));
    return () => {
      live = false;
    };
  }, [router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setKeyError(null);
    if (!wsName.trim()) return setError("Give your workspace a name.");
    if (project.trim() && !KEY_RE.test(key)) return setKeyError("2 to 5 letters or digits, starting with a letter.");
    setBusy(true);
    try {
      await renameWorkspace(wsName.trim());
      if (project.trim()) await api.post("/projects", { key, name: project.trim(), color: nextColor(["#8a8984"]) });
      router.replace("/now");
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && (err.body as { code?: unknown } | null)?.code) setKeyError(projectErrorText(err));
      else setError(err instanceof ApiError && err.code === "network" ? "Jade's server isn't answering. Try again." : "Couldn't save that. Try again.");
    }
  }

  if (!ready) return null;
  return (
    <div className={styles.card}>
      <AuthMark />
      <h1 className={styles.title}>Welcome to Jade</h1>
      <p className={styles.sub}>Two quick things. You can change both later.</p>
      <form className={styles.form} onSubmit={submit} noValidate>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="ws">
            Workspace name
          </label>
          <input id="ws" className={styles.input} value={wsName} maxLength={200} onChange={(e) => setWsName(e.target.value)} autoComplete="organization" />
        </div>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="project">
            First project<span className={styles.opt}>Optional</span>
          </label>
          <div className={styles.pair}>
            <input id="project" className={styles.input} placeholder="Orbit" value={project} maxLength={100} onChange={(e) => setProject(e.target.value)} autoFocus />
            <input
              aria-label="Project key"
              className={`${styles.input} ${styles.mono}`}
              placeholder="ORB"
              value={key}
              maxLength={5}
              onChange={(e) => setTypedKey(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
              aria-invalid={keyError ? true : undefined}
              aria-describedby="key-hint"
            />
          </div>
          {keyError ? (
            <p className={styles.fieldError} id="key-hint">
              {keyError}
            </p>
          ) : (
            <p className={styles.hint} id="key-hint">
              {key ? `Its tasks are numbered ${key}-1, ${key}-2 and so on.` : "A project groups tasks. Agents can be given one project or several."}
            </p>
          )}
        </div>
        {error && (
          <div className={styles.error} role="alert">
            <AlertIcon />
            <span>{error}</span>
          </div>
        )}
        <div className={styles.actions}>
          <button className={styles.submit} type="submit" disabled={busy}>
            {busy ? "Saving…" : "Continue"}
          </button>
          <button className={styles.skip} type="button" onClick={() => router.replace("/now")} disabled={busy}>
            Skip for now
          </button>
        </div>
      </form>
    </div>
  );
}
