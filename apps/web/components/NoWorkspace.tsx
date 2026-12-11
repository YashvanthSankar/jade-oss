"use client";

import { useState } from "react";
import { AlertIcon } from "@/components/Icons";
import { createWorkspace } from "@/lib/api";
import { useAccount } from "@/lib/account";
import styles from "@/app/(auth)/auth.module.css";

/**
 * Signed in, but in no workspace (Task 26): removed from the last one, or left it. The session stays valid. A hosted
 * server offers a fresh workspace; a self-hosted one needs an invite.
 */
export function NoWorkspace({ onLogout }: { onLogout: () => void }) {
  const me = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hosted = me?.hosted ?? false;

  async function create() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await createWorkspace();
      window.location.assign("/onboarding");
    } catch {
      setBusy(false);
      setError("Couldn't create the workspace. Try again.");
    }
  }

  return (
    <main className={`${styles.ground} ${styles.page}`}>
      <div className={styles.card}>
        <div className={styles.mark}>Jade</div>
        <h1 className={styles.title}>You&apos;re not in any workspace</h1>
        <p className={styles.sub}>
          {hosted ? "You left your last workspace, or were removed from it. Start a new one, or open an invite link." : "You left your last workspace, or were removed from it. Ask its owner to invite you again."}
        </p>
        <div className={styles.form}>
          {me?.user.email && (
            <p className={styles.sent}>
              Signed in as <b>{me.user.email}</b>.
            </p>
          )}
          {error && (
            <div className={styles.error} role="alert">
              <AlertIcon />
              <span>{error}</span>
            </div>
          )}
          <div className={styles.actions}>
            {hosted && (
              <button className={styles.submit} type="button" onClick={() => void create()} disabled={busy}>
                {busy ? "Creating…" : "Create a workspace"}
              </button>
            )}
            <button className={hosted ? styles.skip : styles.secondary} type="button" onClick={onLogout}>
              Sign out
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
