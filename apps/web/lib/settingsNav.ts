import type { Role } from "./api";

/**
 * Settings (redesign Task 7, mockups/settings.html): one topic per page at /settings/<id>, in this order, each shown
 * only to who can use it. Viewers see their own account, the look, and who is in the workspace (read-only).
 */
export type SettingsCtx = { role: Role | null; hosted: boolean; serverAdmin: boolean };
export type SettingsSection = {
  id: string;
  label: string;
  /** The sub-nav's group heading. */
  group: "Account" | "Workspace" | "Server";
  /** One line under the page title. */
  desc: string;
  visible(ctx: SettingsCtx): boolean;
};

const team = (ctx: SettingsCtx) => ctx.role === "owner" || ctx.role === "member";
const owner = (ctx: SettingsCtx) => ctx.role === "owner";

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: "account", label: "Account", group: "Account", desc: "Your name, your email and how you sign in.", visible: () => true },
  { id: "appearance", label: "Appearance", group: "Account", desc: "Only affects this device.", visible: () => true },
  { id: "workspace", label: "Workspace", group: "Workspace", desc: "The workspace's name and how long agents' claims last.", visible: team },
  { id: "members", label: "Members", group: "Workspace", desc: "Who is in this workspace, and what each person can do.", visible: (c) => c.role !== "agent" && c.role !== null },
  { id: "agents", label: "Agents & keys", group: "Workspace", desc: "Agents use a key to claim tasks, save checkpoints and ask you questions.", visible: team },
  { id: "billing", label: "Billing", group: "Workspace", desc: "Your plan, what it includes, and invoices.", visible: (c) => c.hosted && team(c) },
  { id: "webhooks", label: "Webhooks", group: "Workspace", desc: "Jade posts signed JSON to your endpoints when things change.", visible: owner },
  { id: "ai", label: "Ask Jade AI", group: "Workspace", desc: "Bring your own key. Ask Jade uses it; agents never do.", visible: team },
  { id: "requests", label: "Requests", group: "Workspace", desc: "People who asked for access to this server.", visible: (c) => !c.hosted && owner(c) },
  // Admin is billing admin (exempt workspaces, codes, the ₹10 test): a hosted server only, as before the redesign.
  { id: "admin", label: "Admin", group: "Server", desc: "Every workspace on this server, and which are exempt.", visible: (c) => c.hosted && c.serverAdmin },
];

export const sectionById = (id: string): SettingsSection | null => SETTINGS_SECTIONS.find((s) => s.id === id) ?? null;
export const visibleSections = (ctx: SettingsCtx): SettingsSection[] => SETTINGS_SECTIONS.filter((s) => s.visible(ctx));

/** Where "Back to app" (and Esc) returns: the last screen outside Settings, this tab. */
const BACK_KEY = "jade-settings-back";
export function rememberAppPath(path: string): void {
  try {
    sessionStorage.setItem(BACK_KEY, path);
  } catch {
    // private mode: back goes to Now
  }
}
export function appPath(): string {
  try {
    return sessionStorage.getItem(BACK_KEY) || "/now";
  } catch {
    return "/now";
  }
}
