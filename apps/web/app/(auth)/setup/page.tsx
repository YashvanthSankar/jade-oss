"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AlertIcon } from "@/components/Icons";
import { ApiError, runSetup, setupStatus } from "@/lib/api";
import styles from "../auth.module.css";
import { AuthMark } from "@/components/auth/AuthMark";

const MIN_PASSWORD = 12;
type Field = "token" | "name" | "email" | "password" | "workspaceName";

export default function SetupPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  // The one-time setup code (production): printed once by the deploy, usually arriving as /setup?token=….
  const [token, setToken] = useState("");
  const [tokenRequired, setTokenRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});

  useEffect(() => {
    document.title = "Jade · Set up";
  }, []);

  // Take the code from ?token= once, then drop it from the address bar (and so from history).
  useEffect(() => {
    const url = new URL(window.location.href);
    const fromUrl = url.searchParams.get("token");
    if (fromUrl) {
      setToken(fromUrl.trim());
      setTokenRequired(true);
      url.searchParams.delete("token");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, []);

  // Setup runs once. If it has, say so (the form would only fail).
  useEffect(() => {
    let live = true;
    setupStatus()
      .then(({ needed, tokenRequired: req }) => {
        if (!live) return;
        if (!needed) setDone(true);
        if (req) setTokenRequired(true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  function validate(): Partial<Record<Field, string>> {
    const errs: Partial<Record<Field, string>> = {};
    if (tokenRequired && !token.trim()) errs.token = "Enter the setup code from the deploy.";
    if (!name.trim()) errs.name = "Enter your name.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = "Enter an email address like you@example.com.";
    if (password.length < MIN_PASSWORD) errs.password = `Use at least ${MIN_PASSWORD} characters.`;
    return errs;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const errs = validate();
    setFieldErrors(errs);
    setError(null);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      await runSetup({
        name: name.trim(),
        email: email.trim(),
        password,
        workspaceName: workspaceName.trim() || undefined,
        token: tokenRequired ? token.trim() : undefined,
      });
      router.replace("/now");
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.code === "already_setup") setDone(true);
      else if (err instanceof ApiError && (err.code === "setup_token_required" || err.code === "setup_token_invalid")) {
        setTokenRequired(true);
        setFieldErrors({
          token: err.code === "setup_token_required" ? "Enter the setup code from the deploy." : "That setup code isn't right. Copy it again from the deploy output.",
        });
      }
      else if (err instanceof ApiError && err.status === 400) {
        const map: Partial<Record<Field, string>> = {};
        for (const p of err.issues) {
          if (p === "email") map.email = "Enter a valid email address.";
          else if (p === "password") map.password = `Use at least ${MIN_PASSWORD} characters.`;
          else if (p === "name") map.name = "Enter your name.";
          else if (p === "workspaceName") map.workspaceName = "Use a shorter workspace name.";
        }
        setFieldErrors(map);
        if (!Object.keys(map).length) setError("Check the fields and try again.");
      } else if (err instanceof ApiError && err.code === "network") {
        setError("Jade's server isn't answering. Check that it's running, then try again.");
      } else setError("Something went wrong on the server. Try again.");
    }
  }

  const field = (id: Field) => ({
    id,
    className: styles.input,
    "aria-invalid": fieldErrors[id] ? true : undefined,
    "aria-describedby": fieldErrors[id] ? `${id}-error` : id === "password" ? "password-hint" : id === "token" ? "token-hint" : undefined,
  });
  const fieldError = (id: Field) =>
    fieldErrors[id] ? (
      <p className={styles.fieldError} id={`${id}-error`}>
        {fieldErrors[id]}
      </p>
    ) : null;

  return (
    <div className={styles.card}>
      <AuthMark />
      <h1 className={styles.title}>Set up Jade</h1>
      <p className={styles.sub}>Create the owner account for this workspace.</p>

      {done ? (
        <div className={styles.form}>
          <div className={styles.error} role="alert">
            <AlertIcon />
            <span>
              Setup is already done. <Link href="/login">Sign in</Link> instead.
            </span>
          </div>
        </div>
      ) : (
        <form className={styles.form} onSubmit={submit} noValidate>
          {tokenRequired && (
            <div className={styles.field}>
              <label className={styles.label} htmlFor="token">
                Setup code
              </label>
              <input
                {...field("token")}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
              {fieldError("token") ?? (
                <p className={styles.hint} id="token-hint">
                  Shown once at the end of the first deploy. It proves you&apos;re the one setting this up.
                </p>
              )}
            </div>
          )}
          <div className={styles.field}>
            <label className={styles.label} htmlFor="name">
              Your name
            </label>
            <input {...field("name")} autoComplete="name" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            {fieldError("name")}
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="email">
              Email
            </label>
            <input {...field("email")} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            {fieldError("email")}
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="password">
              Password
            </label>
            <input
              {...field("password")}
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {fieldError("password") ?? (
              <p className={styles.hint} id="password-hint">
                At least {MIN_PASSWORD} characters.
              </p>
            )}
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="workspaceName">
              Workspace name<span className={styles.opt}>Optional</span>
            </label>
            <input
              {...field("workspaceName")}
              autoComplete="organization"
              placeholder={name.trim() ? `${name.trim()}'s workspace` : "Your workspace"}
              value={workspaceName}
              onChange={(e) => setWorkspaceName(e.target.value)}
            />
            {fieldError("workspaceName")}
          </div>
          {error && (
            <div className={styles.error} role="alert">
              <AlertIcon />
              <span>{error}</span>
            </div>
          )}
          <button className={styles.submit} type="submit" disabled={busy}>
            {busy ? "Creating…" : "Create workspace"}
          </button>
        </form>
      )}
    </div>
  );
}
