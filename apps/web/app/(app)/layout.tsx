"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import AskSheet from "@/components/AskSheet";
import { Shell } from "@/components/Shell";
import { listAgents, listAssignable, logout, setPaymentRequiredHandler, setWorkspaceChangedHandler } from "@/lib/api";
import { billingStore, refreshBilling } from "@/lib/billing";
import { accountStore, refreshAccount, signedOutPath } from "@/lib/account";
import { takeConnectNext } from "@/lib/connect";
import { NoWorkspace } from "@/components/NoWorkspace";
import { forgetChatState } from "@/lib/chat";
import { useRunsLoader } from "@/lib/runCommands";
import { store, useJade } from "@/lib/store";
import { startSync, type SyncStatus } from "@/lib/sync";
import v from "./view.module.css";

/** Signed-in area: loads the workspace, keeps it in sync, and draws the shell around each view. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const ready = useJade((s) => s.ready);
  const [status, setStatus] = useState<SyncStatus>("booting");
  /** Signed in, but in no workspace (Task 26): removed from the last one, or left it. */
  const [noWorkspace, setNoWorkspace] = useState(false);
  // Agent runs (Task 25): mission control, the sidebar's "waiting on you" count and the morning glance.
  useRunsLoader();

  useEffect(() => {
    // The session moved to another workspace (a switch in another tab, or removal): start over from a clean page.
    const reload = () => window.location.assign("/now");
    setWorkspaceChangedHandler(reload);
    const sync = startSync({
      onStatus: setStatus,
      onSignedOut: async () => {
        store.getState().reset();
        accountStore.getState().set(null);
        forgetChatState(window.localStorage);
        router.replace(await signedOutPath());
      },
      onWorkspaceChanged: reload,
      onNoWorkspace: () => {
        store.getState().reset();
        setNoWorkspace(true);
        void refreshAccount();
      },
    });
    return () => {
      sync.stop();
      setWorkspaceChangedHandler(null);
    };
  }, [router]);

  // Agent keys: names for avatars and "… is editing", and each key's latest writes for "agents working"
  // (best effort: viewers can't list keys). The Agents page refreshes this after create and revoke.
  useEffect(() => {
    if (!ready) return;
    // Signed in on the way to approving `jadectl connect` (Task 35: Google and onboarding land here): go back there.
    const connect = takeConnectNext();
    if (connect) router.replace(connect);
    void refreshAccount();
    // Billing (Task 27): the plan, for the banner; kept fresh on focus and every 5 minutes, and after any 402.
    void refreshBilling();
    setPaymentRequiredHandler(() => void refreshBilling());
    const onFocus = () => void refreshBilling();
    window.addEventListener("focus", onFocus);
    const every = setInterval(() => void refreshBilling(), 5 * 60_000);
    listAgents()
      .then((r) => store.getState().setAgentKeys(r.agents))
      .catch(() => {});
    // Agents tasks can be given to (the drawer's picker), with names for every member, not only key owners.
    listAssignable()
      .then((r) => store.getState().setAssignable(r.agents))
      .catch(() => {});
    return () => {
      window.removeEventListener("focus", onFocus);
      clearInterval(every);
      setPaymentRequiredHandler(null);
      billingStore.getState().set(null);
    };
  }, [ready]);

  // A short wait before saying anything, so a fast local load never flashes a message.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 600);
    return () => clearTimeout(t);
  }, []);

  const onLogout = useCallback(async () => {
    await logout().catch(() => {});
    forgetChatState(window.localStorage);
    store.getState().reset();
    accountStore.getState().set(null);
    router.replace(await signedOutPath());
  }, [router]);

  if (noWorkspace) return <NoWorkspace onLogout={onLogout} />;

  // The ground alone until the workspace arrives (a local bootstrap takes a few ms).
  if (!ready) {
    return status === "offline" ? (
      <p className={v.offline} role="status">
        Can&apos;t reach Jade&apos;s server. Trying again…
      </p>
    ) : slow ? (
      <p className={v.offline} role="status">
        Loading your workspace…
      </p>
    ) : null;
  }
  return (
    <>
      <Shell onLogout={onLogout} offline={status === "offline"}>
        {children}
      </Shell>
      {/* Ask Jade (⌘J): mounted once, outside the screens, so the conversation survives moving between them. */}
      <AskSheet />
    </>
  );
}
