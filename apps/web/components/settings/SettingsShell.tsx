"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAccount } from "@/lib/account";
import { useEscapeLayer } from "@/lib/escape";
import { appPath, sectionById, visibleSections, type SettingsSection } from "@/lib/settingsNav";
import { isTyping } from "@/lib/shortcuts";
import { useJade } from "@/lib/store";
import { Icon, type IconName } from "../ui/Icon";
import st from "./settings.module.css";

/**
 * Settings' own shell (redesign Task 7, mockups/settings.html). On a desktop the sub-nav takes the sidebar's place on
 * the ground: "Back to app (esc)", then the pages by group. On a phone the app's own navigation stays; each page has
 * "‹ Settings", which opens the list of pages, and a page is one tap from it.
 */

const ICON: Record<string, IconName> = {
  account: "person",
  appearance: "palette",
  workspace: "folder",
  members: "people",
  agents: "key",
  billing: "card",
  webhooks: "webhook",
  ai: "ask",
  requests: "inbox",
  admin: "shield",
};

/** The pages this person can open, once the account (hosted, server admin) is known. */
export function useSettingsSections(): { sections: SettingsSection[]; known: boolean } {
  const role = useJade((s) => s.role);
  const account = useAccount();
  const known = !!account;
  return { sections: visibleSections({ role, hosted: !!account?.hosted, serverAdmin: !!account?.serverAdmin }), known };
}

function NavList({ current, onPick, sections }: { current: string; onPick?: () => void; sections: SettingsSection[] }) {
  const groups = ["Account", "Workspace", "Server"] as const;
  return (
    <>
      {groups.map((g) => {
        const items = sections.filter((s) => s.group === g);
        if (!items.length) return null;
        return (
          <div key={g} className={st.navGroup} role="group" aria-label={g}>
            <div className={st.grp}>{g}</div>
            {items.map((s) => (
              <Link key={s.id} href={`/settings/${s.id}`} className={st.nav} aria-current={current === s.id ? "page" : undefined} onClick={onPick} scroll={false}>
                <Icon name={ICON[s.id] ?? "settings"} className={st.ic} />
                <span>{s.label}</span>
                <span className={st.chev} aria-hidden>
                  <Icon name="right" size={14} />
                </span>
              </Link>
            ))}
          </div>
        );
      })}
    </>
  );
}

/** The desktop sub-nav, in the sidebar's column. */
export function SettingsNav() {
  const pathname = usePathname();
  const router = useRouter();
  const current = pathname.split("/")[2] ?? "account";
  const { sections } = useSettingsSections();
  return (
    <nav className={st.snav} aria-label="Settings">
      <button type="button" className={st.backlink} onClick={() => router.push(appPath())}>
        <Icon name="left" />
        <span>Back to app</span>
        <span className="kbd">esc</span>
      </button>
      <NavList current={current} sections={sections} />
    </nav>
  );
}

/**
 * One settings page: the title (Cal Sans) and its line, then the page. Esc with nothing else open goes back to the
 * app. On a phone, "‹ Settings" opens the list of pages over the page.
 */
export function SettingsPage({ id, actions, children }: { id: string; actions?: React.ReactNode; children: React.ReactNode }) {
  const router = useRouter();
  const section = sectionById(id);
  const { sections } = useSettingsSections();
  const [list, setList] = useState(false);
  useEffect(() => {
    if (section) document.title = `Jade · ${section.label}`;
    setList(false);
  }, [section]);
  // The lowest layer of all: Esc closes anything above it first (lib/escape.ts), then leaves Settings.
  useEscapeLayer(true, 1, () => {
    // Esc in a field leaves the field, not Settings.
    const a = document.activeElement;
    if (isTyping(a)) return void (a as HTMLElement).blur();
    if (list) setList(false);
    else router.push(appPath());
  });
  // A moved section that starts with the page's own name ("Members" on Members) keeps its heading for screen readers only.
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const h = bodyRef.current?.querySelector(":scope > section:first-child > h2:first-child, :scope > section:first-of-type > h2:first-child");
    if (h && section && h.textContent?.trim() === section.label) h.classList.add("sr-only");
  });
  if (!section) return null;
  return (
    <div className={st.page}>
      <button type="button" className={st.phoneBack} onClick={() => setList(true)} aria-expanded={list}>
        <Icon name="back" size={18} />
        Settings
      </button>
      <header className={st.head}>
        <div className={st.headText}>
          <h1 className={st.title}>{section.label}</h1>
          <p className={st.desc}>{section.desc}</p>
        </div>
        {actions}
      </header>
      <div className={st.body} ref={bodyRef}>
        {children}
      </div>
      {list && (
        <div className={st.phoneList} role="dialog" aria-modal="true" aria-label="Settings">
          <div className={st.phoneListHead}>
            <span className={st.title}>Settings</span>
            <button type="button" className={st.close} onClick={() => setList(false)} aria-label="Close">
              <Icon name="x" />
            </button>
          </div>
          <NavList current={id} sections={sections} onPick={() => setList(false)} />
        </div>
      )}
    </div>
  );
}
