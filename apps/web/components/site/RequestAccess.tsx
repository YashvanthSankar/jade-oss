"use client";

import { checkWaitlist, WAITLIST_NOTE_MAX } from "@jade/core/src/waitlist.ts";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";

type Phase = "closed" | "open" | "sending" | "sent";

/** What a failed request says to the visitor. */
export function requestError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429) return "That’s a lot of requests from here. Try again in an hour.";
    if (e.status === 400 && e.issues.includes("note")) return `Keep the note under ${WAITLIST_NOTE_MAX} characters.`;
    if (e.status === 400) return "That email doesn’t look right.";
    if (e.status === 0) return "Couldn’t reach Jade. Try again.";
  }
  return "Something went wrong. Try again.";
}

/**
 * "Request access" (Ruling 48): a button that opens into an inline form (email and an optional note) and
 * posts to /api/v1/waitlist. The `cta` one (in the footer, on every page) also opens when any link to #request is
 * followed (the header's), or when a page opens at /#request.
 */
export function RequestAccess({ variant }: { variant: "hero" | "cta" }) {
  const [phase, setPhase] = useState<Phase>("closed");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    if (phase === "open") emailRef.current?.focus({ preventScroll: true });
  }, [phase]);

  useEffect(() => {
    if (variant !== "cta") return;
    const open = () => setPhase((p) => (p === "closed" ? "open" : p));
    if (location.hash === "#request") open();
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.('a[href="#request"], a[href="/#request"]')) open();
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [variant]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (phase === "sending") return;
    const checked = checkWaitlist({ email, note: note || undefined });
    if (!checked.ok) return setError(checked.field === "note" ? `Keep the note under ${WAITLIST_NOTE_MAX} characters.` : "Enter an email address we can write to.");
    setError(null);
    setPhase("sending");
    try {
      await api.post("/waitlist", { email: checked.value.email, ...(checked.value.note ? { note: checked.value.note } : {}) });
      setPhase("sent");
    } catch (err) {
      setError(requestError(err));
      setPhase("open");
    }
  }

  if (phase === "closed")
    return (
      <button type="button" className="btn primary lg" onClick={() => setPhase("open")} aria-expanded="false">
        Request access
      </button>
    );
  if (phase === "sent")
    return (
      <p className="ra-done" role="status">
        Thanks. We’ll write to you when there’s a place for you.
      </p>
    );
  return (
    <form className={`ra ra-${variant}`} onSubmit={submit} noValidate aria-label="Request access">
      <div className="ra-fields">
        <label className="ra-label" htmlFor={`${id}-email`}>
          Email
        </label>
        <input
          ref={emailRef}
          id={`${id}-email`}
          className="ra-input"
          type="email"
          autoComplete="email"
          inputMode="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError(null);
          }}
          aria-invalid={error && !error.startsWith("Keep") ? true : undefined}
          maxLength={254}
          required
        />
        <label className="ra-label" htmlFor={`${id}-note`}>
          Note (optional)
        </label>
        <input
          id={`${id}-note`}
          className="ra-input"
          type="text"
          placeholder="What would you run on it? (optional)"
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            setError(null);
          }}
          maxLength={WAITLIST_NOTE_MAX}
        />
        <button type="submit" className="btn primary lg" disabled={phase === "sending"}>
          {phase === "sending" ? "Sending…" : "Send"}
        </button>
      </div>
      {error ? (
        <p className="ra-err" role="alert">
          {error}
        </p>
      ) : (
        <p className="ra-help">We only use your email to reply to you.</p>
      )}
    </form>
  );
}
