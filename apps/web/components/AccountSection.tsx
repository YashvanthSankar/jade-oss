"use client";

import { useEffect, useState } from "react";
import { logoutEverywhere, renameMe } from "@/lib/api";
import { refreshAccount, signedOutPath, useAccount } from "@/lib/account";
import { store } from "@/lib/store";
import { useEscGuard } from "@/lib/escape";
import p from "@/components/pages.module.css";
import m from "@/components/members.module.css";

/** Settings → Account (Task 26): your name, your email, how you sign in, and "Sign out everywhere". */
export function AccountSection() {
  const account = useAccount();
  const [name, setName] = useState(account?.user.name ?? "");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  useEscGuard(ask, () => setAsk(false));
  useEscGuard(!ask && !!account && name.trim() !== account.user.name);
  useEffect(() => {
    if (!account) void refreshAccount();
  }, [account]);
  useEffect(() => setName(account?.user.name ?? ""), [account?.user.name]);
  if (!account) return null;

  const save = async () => {
    if (!name.trim() || name.trim() === account.user.name) return;
    setError(null);
    try {
      const r = await renameMe(name.trim());
      const s = store.getState();
      if (s.me) store.setState({ me: { ...s.me, name: r.user.name } });
      await refreshAccount();
      setSaved(true);
      setTimeout(() => setSaved(false), 2400);
    } catch {
      setError("Couldn't save your name. Try again.");
    }
  };

  const everywhere = async () => {
    setBusy(true);
    try {
      await logoutEverywhere();
      window.location.assign(await signedOutPath());
    } catch {
      setBusy(false);
      setError("Couldn't sign out everywhere. Try again.");
    }
  };

  const methods: { label: string; detail?: string }[] = [];
  if (account.signIn.email) methods.push({ label: "Email code", detail: account.user.email ?? undefined });
  for (const g of account.signIn.google) methods.push({ label: "Google", detail: g ?? undefined });
  if (account.signIn.password) methods.push({ label: "Password" });

  return (
    <section className={p.section} aria-labelledby="account-h" id="account">
      <h2 className={p.group} id="account-h">
        Account
      </h2>
      <div className={p.row}>
        <div>
          <div className={p.label} id="myname-label">
            Your name
          </div>
          <div className={p.desc}>What teammates see on tasks and in the members list.</div>
        </div>
        <div className={p.ctrl}>
          <div className={p.inline}>
            <input className={p.input} aria-labelledby="myname-label" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} style={{ flex: 1 }} />
            <button className="btn" type="button" onClick={() => void save()} disabled={!name.trim() || name.trim() === account.user.name}>
              Update
            </button>
          </div>
          {saved && <div className={p.saved}>Saved.</div>}
          {error && (
            <div className={p.err} role="alert">
              {error}
            </div>
          )}
        </div>
      </div>
      <div className={p.row}>
        <div>
          <div className={p.label}>Email</div>
          <div className={p.desc}>Sign-in codes and invites go here.</div>
        </div>
        <div className={p.ctrl}>
          <div className={p.value}>{account.user.email}</div>
        </div>
      </div>
      <div className={p.row}>
        <div>
          <div className={p.label}>Sign-in methods</div>
          <div className={p.desc}>A Google account with the same email links itself the first time you use it.</div>
        </div>
        <div className={p.ctrl}>
          <div className={m.methods}>
            {methods.map((x) => (
              <div key={`${x.label}${x.detail ?? ""}`}>
                {x.label} {x.detail && <span>{x.detail}</span>}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className={p.row}>
        <div>
          <div className={p.label}>Sign out everywhere</div>
          <div className={p.desc}>Ends every session on every device, this one included. Agent keys keep working.</div>
        </div>
        <div className={p.ctrl}>
          {ask ? (
            <span className={p.ask} style={{ justifyContent: "flex-start" }}>
              Sign out of every device?
              <button className={`btn ${p.dangerBtn}`} type="button" onClick={() => void everywhere()} disabled={busy}>
                {busy ? "Signing out…" : "Sign out everywhere"}
              </button>
              <button className={p.textbtn} type="button" onClick={() => setAsk(false)}>
                Cancel
              </button>
            </span>
          ) : (
            <div>
              <button className={`btn ${p.danger}`} type="button" onClick={() => setAsk(true)}>
                Sign out everywhere
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
