"use client";

import { notFound, useParams } from "next/navigation";
import { useState } from "react";
import { AccountSection } from "@/components/AccountSection";
import { AdminPage } from "@/components/AdminPage";
import { BillingPage } from "@/components/BillingPage";
import { MembersSection } from "@/components/MembersSection";
import { OwnerRequests } from "@/components/RequestsSection";
import { OwnerWebhooks } from "@/components/WebhooksSection";
import { AgentKeys } from "@/components/settings/AgentKeys";
import { AiSection, LeaseSection } from "@/components/settings/sections";
import { SettingsPage, useSettingsSections } from "@/components/settings/SettingsShell";
import st from "@/components/settings/settings.module.css";
import { ConfirmDialog } from "@/components/ui/Menu";
import { leaveWorkspace } from "@/lib/api";
import { memberErrorText } from "@/components/MembersSection";
import { sectionById } from "@/lib/settingsNav";
import { useJade } from "@/lib/store";
import { useTheme } from "@/lib/theme";

/**
 * Settings (redesign Task 7): one topic per page at /settings/<id>, in the settings shell. The sections themselves are
 * moved, not rewritten. /settings/billing (Razorpay's return URL) and /settings/admin are served here too. An unknown
 * id is a 404; a page this person can't use says so.
 */
export default function Settings() {
  const { section } = useParams<{ section: string }>();
  const role = useJade((s) => s.role);
  const { sections, known } = useSettingsSections();
  if (!sectionById(section)) notFound();
  // Wait for the account (hosted? server admin?) and the role before deciding a page isn't yours: no false
  // "not available" flash, for example when Razorpay returns to /settings/billing.
  if ((!known || role === null) && section !== "account" && section !== "appearance") {
    return (
      <SettingsPage id={section}>
        <div className={st.loading} aria-busy />
      </SettingsPage>
    );
  }
  if (!sections.some((x) => x.id === section)) {
    return (
      <SettingsPage id={section}>
        <p className={st.denied} data-testid="settings-denied">
          {role === "viewer" ? "Viewers can't change this. Ask the workspace owner." : "This page isn't available to you here."}
        </p>
      </SettingsPage>
    );
  }
  const body: Record<string, React.ReactNode> = {
    account: <AccountSection />,
    appearance: <Appearance />,
    workspace: (
      <>
        <MembersSection show="name" />
        <LeaseSection role={role} />
        <DangerZone />
      </>
    ),
    members: <MembersSection show="people" />,
    agents: <AgentKeys />,
    billing: <BillingPage />,
    webhooks: <OwnerWebhooks role={role} />,
    ai: <AiSection />,
    requests: <OwnerRequests role={role} />,
    admin: <AdminPage />,
  };
  return <SettingsPage id={section}>{body[section]}</SettingsPage>;
}

/** Light or Dark, remembered on this device (lib/theme.ts has no "match system", so neither does this page). */
function Appearance() {
  const [theme, toggle] = useTheme();
  return (
    <section className={st.block} aria-label="Theme">
      <h2 className={st.blockH}>Theme</h2>
      <div className={st.themes} role="radiogroup" aria-label="Theme">
        {(["light", "dark"] as const).map((t) => (
          <button key={t} type="button" role="radio" aria-checked={theme === t} className={st.th} onClick={() => theme !== t && toggle()}>
            <span className={`${st.pv} ${t === "dark" ? st.pvDark : st.pvLight}`} aria-hidden>
              <i />
              <i>
                <b />
                <b />
                <b />
              </i>
            </span>
            {t === "light" ? "Light" : "Dark"}
          </button>
        ))}
      </div>
    </section>
  );
}

/** The workspace's one destructive action for anyone but the last owner: leave it. */
function DangerZone() {
  const workspace = useJade((s) => s.workspace);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <section className={`${st.block} ${st.danger}`} aria-label="Danger zone">
      <h2 className={st.blockH}>Danger zone</h2>
      <div className={st.group}>
        <div className={st.srow}>
          <div className={st.l}>
            <b>Leave this workspace</b>
            <span>You lose access to its projects at once. A workspace keeps at least one owner.</span>
            {error && (
              <span className={st.err} role="alert">
                {error}
              </span>
            )}
          </div>
          <button type="button" className={`btn ${st.dangerBtn}`} onClick={() => setAsking(true)}>
            Leave…
          </button>
        </div>
      </div>
      {asking && (
        <ConfirmDialog
          title={`Leave ${workspace?.name ?? "this workspace"}?`}
          confirm={busy ? "Leaving…" : "Leave workspace"}
          danger
          busy={busy}
          onCancel={() => setAsking(false)}
          onConfirm={async () => {
            setBusy(true);
            setError(null);
            try {
              await leaveWorkspace();
              window.location.assign("/now");
            } catch (e) {
              setBusy(false);
              setAsking(false);
              setError(memberErrorText(e));
            }
          }}
        >
          You lose access to its projects, tasks and agents at once. Someone with the owner role can invite you back.
        </ConfirmDialog>
      )}
    </section>
  );
}
