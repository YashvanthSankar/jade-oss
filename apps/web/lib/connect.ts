import { api } from "./api";

/**
 * `npx jadectl connect` (Task 35): the /connect page's calls, and where a person goes back to after signing in. Only
 * a /connect address is ever a "next" (no open redirect): from ?next= or from what /connect left in sessionStorage
 * (Google sign-in and sign-up's onboarding go through pages that drop the query).
 */
export const CONNECT_NEXT_KEY = "jade:connect-next";
const SAFE = /^\/connect(\?code=[A-Za-z0-9-]{1,16})?$/;
export const safeConnectNext = (v: string | null | undefined): string | null => (v && SAFE.test(v) ? v : null);

/** Remembers the /connect page to come back to (10 minutes, like the request). */
export function rememberConnect(path: string, storage: Pick<Storage, "setItem"> = window.sessionStorage): void {
  if (safeConnectNext(path)) storage.setItem(CONNECT_NEXT_KEY, JSON.stringify({ path, at: Date.now() }));
}

/** The /connect page to return to, once (it is forgotten as it is read), or null. */
export function takeConnectNext(storage: Pick<Storage, "getItem" | "removeItem"> = window.sessionStorage, now = Date.now()): string | null {
  const raw = storage.getItem(CONNECT_NEXT_KEY);
  if (!raw) return null;
  storage.removeItem(CONNECT_NEXT_KEY);
  try {
    const v = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (typeof v.at !== "number" || now - v.at > 10 * 60_000) return null;
    return safeConnectNext(typeof v.path === "string" ? v.path : null);
  } catch {
    return null;
  }
}

/** Forgets the remembered /connect page (the person reached it). */
export function forgetConnectNext(storage: Pick<Storage, "removeItem"> = window.sessionStorage): void {
  storage.removeItem(CONNECT_NEXT_KEY);
}

/** Where to go after signing in: ?next= when it is a /connect page, else what /connect remembered, else `fallback`. */
export function afterSignIn(params: URLSearchParams | null, fallback: string): string {
  const next = safeConnectNext(params?.get("next"));
  if (typeof window === "undefined") return next ?? fallback;
  // Read (and so forget) the remembered page either way, so it can't send the person back to /connect later.
  const remembered = takeConnectNext();
  return next ?? remembered ?? fallback;
}

export type ConnectTool = "claude-code" | "codex" | "cursor";
export const TOOL_NAME: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor" };

export interface ConnectWorkspace {
  id: string;
  name: string;
  role: "owner" | "member" | "viewer";
  active: boolean;
  canApprove: boolean;
  reason: "viewer" | "read_only" | null;
  keysLeft: number | null;
  projects: { id: string; key: string; name: string }[];
}
export interface ConnectRequest {
  /** sameNetwork: the browser is on the network the CLI started from; if not, the code must be typed. */
  request: { code: string; hostname: string; clientName: string; tools: string[]; expiresAt: string; sameNetwork: boolean };
  workspaces: ConnectWorkspace[];
  upgradeUrl: string;
}
export interface ApproveResult {
  hostname: string;
  created: { tool: string; name: string; keyId: string }[];
  skipped: { tool: string; name: string; reason: string; message: string }[];
  upgradeUrl: string;
}

export const connectRequest = (code: string) => api.get<ConnectRequest>(`/connect/request?code=${encodeURIComponent(code)}`);
export const approveConnect = (b: { code: string; confirmCode?: string; workspaceId: string; allProjects?: boolean; projectIds?: string[]; scopes: string[] }) =>
  api.post<ApproveResult>("/connect/approve", b);
export const denyConnect = (code: string) => api.post<void>("/connect/deny", { code });
