"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AlertIcon } from "@/components/Icons";
import { ApiError, api, authConfig, login, setupStatus, type AuthConfig } from "@/lib/api";
import { useCountdown } from "@/lib/useCountdown";
import { afterSignIn } from "@/lib/connect";
import styles from "../auth.module.css";
import { AuthMark } from "@/components/auth/AuthMark";

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"empty" | "invalid" | "network" | "other" | null>(null);
  const [wait, startWait] = useCountdown();
  // Other ways in (Task 26): an email code or Google, when this server offers them.
  const [config, setConfig] = useState<AuthConfig | null>(null);

  useEffect(() => {
    document.title = "Jade · Sign in";
  }, []);

  // Already signed in → Today. No account yet → setup.
  useEffect(() => {
    authConfig()
      .then(setConfig)
      .catch(() => {});
  }, []);

  useEffect(() => {
    let live = true;
    setupStatus()
      .then(async ({ needed }) => {
        if (!live) return;
        if (needed) return router.replace("/setup");
        await api.get("/auth/me");
        if (live) router.replace(afterSignIn(params, "/now"));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [router, params]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || wait > 0) return;
    if (!email.trim() || !password) return setError("empty");
    setBusy(true);
    setError(null);
    try {
      await login({ email: email.trim(), password });
      router.replace(afterSignIn(params, "/now"));
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.status === 429) startWait(err.retryAfter ?? 60);
      else if (err instanceof ApiError && err.status === 401) setError("invalid");
      else if (err instanceof ApiError && err.code === "network") setError("network");
      else setError("other");
    }
  }

  const MESSAGES = {
    empty: "Enter your email and password.",
    invalid: "That email and password don't match.",
    network: "Jade's server isn't answering. Check that it's running, then try again.",
    other: "Something went wrong on the server. Try again.",
  };
  const message = wait > 0 ? `Too many tries. Try again in ${wait} s.` : error ? MESSAGES[error] : null;

  return (
    <div className={styles.card}>
      <AuthMark />
      <h1 className={styles.title}>Sign in</h1>
      <p className={styles.sub}>Welcome back.</p>
      <form className={styles.form} onSubmit={submit} noValidate>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="email">
            Email
          </label>
          <input
            id="email"
            className={styles.input}
            type="email"
            autoComplete="username"
            autoFocus
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={error === "invalid" || undefined}
          />
        </div>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="password">
            Password
          </label>
          <input
            id="password"
            className={styles.input}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={error === "invalid" || undefined}
          />
        </div>
        {message && (
          <div className={styles.error} role="alert">
            <AlertIcon />
            <span>{message}</span>
          </div>
        )}
        <button className={styles.submit} type="submit" disabled={busy || wait > 0}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      {config && (config.methods.email || config.methods.google) && (
        <div className={styles.foot}>
          <Link className={styles.link} href="/signin">
            {config.methods.email ? "Email me a code instead" : "Continue with Google instead"}
          </Link>
          {config.hosted && (
            <span>
              New to Jade? <Link className={styles.link} href="/signup">Create a workspace</Link>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
