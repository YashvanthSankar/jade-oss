"use client";

import { useState } from "react";
import { AlertIcon } from "@/components/Icons";
import { emailStart, emailVerify, googleStartUrl, type VerifyResult } from "@/lib/api";
import { looksLikeEmail, signInErrorText } from "@/lib/accounts";
import { useCountdown } from "@/lib/useCountdown";
import styles from "@/app/(auth)/auth.module.css";
import { CodeInput } from "./CodeInput";

/** How long before "Resend code" works again (the server allows one code a minute per address). */
const RESEND_S = 60;

/**
 * Sign in (or up) with Google or an email code (Task 26): an email field, then six boxes for the code we send.
 * `fixedEmail` (an invite) locks the address. `onDone` gets the verify answer; the session cookie is already set.
 */
export function EmailCodeFlow({
  mode,
  google,
  emailEnabled,
  fixedEmail,
  invite,
  onDone,
  initialError,
}: {
  mode: "signin" | "signup" | "invite";
  google: boolean;
  emailEnabled: boolean;
  fixedEmail?: string;
  invite?: string;
  onDone: (r: VerifyResult) => void;
  initialError?: string | null;
}) {
  const [email, setEmail] = useState(fixedEmail ?? "");
  const [step, setStep] = useState<"email" | "code">("email");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [badCode, setBadCode] = useState(false);
  const [wait, startWait] = useCountdown();

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    if (busy) return;
    if (!looksLikeEmail(email)) return setError("Enter an email address like you@example.com.");
    setBusy(true);
    setError(null);
    try {
      await emailStart(email.trim(), invite);
      setStep("code");
      setCode("");
      setBadCode(false);
      startWait(RESEND_S);
    } catch (err) {
      setError(signInErrorText(err, mode));
      const ra = (err as { retryAfter?: number | null }).retryAfter;
      if (ra && step === "code") startWait(ra);
    } finally {
      setBusy(false);
    }
  }

  async function verify(value: string) {
    if (busy || value.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      const r = await emailVerify(email.trim(), value, invite);
      onDone(r);
    } catch (err) {
      setBusy(false);
      setBadCode(true);
      setError(signInErrorText(err, mode));
    }
  }

  const googleLabel = mode === "signup" ? "Sign up with Google" : "Continue with Google";
  const googleHref = googleStartUrl({ invite, hint: fixedEmail });

  if (step === "code") {
    return (
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          void verify(code);
        }}
        noValidate
      >
        <p className={styles.sent}>
          We sent a 6-digit code to <b>{email.trim()}</b>. It works for 10 minutes.
        </p>
        <CodeInput
          value={code}
          onChange={(v) => {
            setCode(v);
            setBadCode(false);
          }}
          onComplete={(v) => void verify(v)}
          invalid={badCode}
          disabled={busy}
          autoFocus
        />
        {error && (
          <div className={styles.error} role="alert">
            <AlertIcon />
            <span>{error}</span>
          </div>
        )}
        <button className={styles.submit} type="submit" disabled={busy || code.length !== 6}>
          {busy ? "Checking…" : mode === "signup" ? "Create workspace" : mode === "invite" ? "Join" : "Sign in"}
        </button>
        <div className={styles.row}>
          <button type="button" className={styles.link} disabled={wait > 0 || busy} onClick={() => void send()}>
            {wait > 0 ? `Resend code in ${wait} s` : "Resend code"}
          </button>
          {!fixedEmail && (
            <button
              type="button"
              className={styles.link}
              onClick={() => {
                setStep("email");
                setError(null);
              }}
            >
              Use another email
            </button>
          )}
        </div>
      </form>
    );
  }

  return (
    <form className={styles.form} onSubmit={send} noValidate>
      {google && (
        <>
          <a className={styles.google} href={googleHref}>
            {googleLabel}
          </a>
          {emailEnabled && <div className={styles.or}>or</div>}
        </>
      )}
      {emailEnabled && (
        <>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="email">
              Email
            </label>
            {fixedEmail ? (
              <div className={styles.fixed} id="email">
                {fixedEmail}
              </div>
            ) : (
              <input
                id="email"
                className={styles.input}
                type="email"
                autoComplete="email"
                autoFocus={!google}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                aria-invalid={(error !== null && !looksLikeEmail(email)) || undefined}
              />
            )}
          </div>
          {error && (
            <div className={styles.error} role="alert">
              <AlertIcon />
              <span>{error}</span>
            </div>
          )}
          <button className={styles.submit} type="submit" disabled={busy}>
            {busy ? "Sending…" : "Email me a code"}
          </button>
        </>
      )}
      {!emailEnabled && error && (
        <div className={styles.error} role="alert">
          <AlertIcon />
          <span>{error}</span>
        </div>
      )}
    </form>
  );
}
