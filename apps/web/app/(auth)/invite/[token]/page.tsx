"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { EmailCodeFlow } from "@/components/auth/EmailCodeFlow";
import { AlertIcon } from "@/components/Icons";
import { acceptInvite, account, ApiError, authConfig, getInvite, logout, type Account, type AuthConfig, type InviteLink } from "@/lib/api";
import { googleErrorText, signInErrorText } from "@/lib/accounts";
import styles from "../../auth.module.css";
import { AuthMark } from "@/components/auth/AuthMark";

type State =
  | { kind: "loading" }
  | { kind: "gone"; reason: "invalid" | "used" | "revoked" | "expired" | "error" }
  | { kind: "open"; invite: InviteLink; me: Account | null; config: AuthConfig };

const GONE: Record<Extract<State, { kind: "gone" }>["reason"], { title: string; text: string }> = {
  invalid: { title: "This invite link isn't valid", text: "Check that you copied the whole link from the email." },
  used: { title: "This invite was already used", text: "If that was you, sign in to find the workspace." },
  revoked: { title: "This invite was withdrawn", text: "Ask the person who invited you to send a new one." },
  expired: { title: "This invite has expired", text: "Invites work for 7 days. Ask the person who invited you to send a new one." },
  error: { title: "Couldn't open this invite", text: "Jade's server didn't answer. Try again in a moment." },
};

/** Join a workspace from an emailed link (Task 26). */
export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const params = useSearchParams();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(googleErrorText(params.get("error")));

  useEffect(() => {
    document.title = "Jade · Join a workspace";
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const invite = await getInvite(token);
        const [me, config] = await Promise.all([account().catch(() => null), authConfig()]);
        if (live) setState({ kind: "open", invite, me, config });
      } catch (e) {
        if (!live) return;
        const code = e instanceof ApiError ? e.code : "";
        const reason = e instanceof ApiError && e.status === 404 ? "invalid" : code === "invite_used" ? "used" : code === "invite_revoked" ? "revoked" : code === "invite_expired" ? "expired" : "error";
        setState({ kind: "gone", reason });
      }
    })();
    return () => {
      live = false;
    };
  }, [token]);

  async function join() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await acceptInvite(token);
      window.location.assign("/now");
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.status === 410) setState({ kind: "gone", reason: "used" });
      else setError(e instanceof ApiError && e.code === "wrong_account" ? "You're signed in with another email than this invite's." : signInErrorText(e, "invite"));
    }
  }

  const head = (title: string, sub?: React.ReactNode) => (
    <>
      <AuthMark />
      <h1 className={styles.title}>{title}</h1>
      {sub && <p className={styles.sub}>{sub}</p>}
    </>
  );

  if (state.kind === "loading") return <div className={styles.card}>{head("Join a workspace")}</div>;
  if (state.kind === "gone") {
    const g = GONE[state.reason];
    return (
      <div className={styles.card}>
        {head(g.title, g.text)}
        <div className={styles.foot}>
          <Link className={styles.link} href="/signin">
            Go to sign in
          </Link>
        </div>
      </div>
    );
  }

  const { invite, me, config } = state;
  const role = invite.role === "viewer" ? "a viewer" : "a member";
  const sub = `${invite.inviter ?? "Someone"} invited you to join as ${role}.`;
  const title = `Join ${invite.workspace.name}`;

  if (me) {
    const same = me.user.email === invite.email;
    return (
      <div className={styles.card}>
        {head(title, sub)}
        <div className={styles.form}>
          {same ? (
            <p className={styles.sent}>
              Signed in as <b>{me.user.email}</b>.
            </p>
          ) : (
            <div className={styles.note} role="status">
              This invite is for <b>{invite.email}</b>, but you're signed in as <b>{me.user.email}</b>. Sign out, then open the link again.
            </div>
          )}
          {error && (
            <div className={styles.error} role="alert">
              <AlertIcon />
              <span>{error}</span>
            </div>
          )}
          {same ? (
            <button className={styles.submit} type="button" onClick={() => void join()} disabled={busy}>
              {busy ? "Joining…" : `Join ${invite.workspace.name}`}
            </button>
          ) : (
            <button
              className={styles.secondary}
              type="button"
              onClick={async () => {
                await logout().catch(() => {});
                window.location.reload();
              }}
            >
              Sign out
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.card}>
      {head(title, sub)}
      <EmailCodeFlow
        mode="invite"
        google={config.methods.google}
        emailEnabled={config.methods.email}
        fixedEmail={invite.email}
        invite={token}
        initialError={error}
        onDone={(r) => {
          if (r.invite === "accepted") window.location.assign("/now");
          else window.location.reload();
        }}
      />
    </div>
  );
}
