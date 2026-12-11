import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { account as fetchAccount, authConfig, setupStatus, type Account } from "./api";

/**
 * The signed-in person's account (Task 26): their workspaces (the sidebar's switcher) and sign-in methods. Loaded
 * by the app layout once the workspace is in; refreshed after a rename or an invite.
 */
export const accountStore = createStore<{ account: Account | null; set(a: Account | null): void }>()((set) => ({
  account: null,
  set: (account) => set({ account }),
}));
export const useAccount = () => useStore(accountStore, (s) => s.account);

export async function refreshAccount(): Promise<Account | null> {
  const a = await fetchAccount().catch(() => null);
  accountStore.getState().set(a);
  return a;
}

/**
 * Where a signed-out person goes: first-run setup, else the sign-in page for this server. A self-hosted server
 * keeps /login (its password page, as before); a hosted one uses /signin (email code and Google).
 */
export async function signedOutPath(): Promise<string> {
  const [setup, cfg] = await Promise.all([setupStatus().catch(() => null), authConfig().catch(() => null)]);
  if (setup?.needed) return "/setup";
  return cfg?.hosted ? "/signin" : "/login";
}
