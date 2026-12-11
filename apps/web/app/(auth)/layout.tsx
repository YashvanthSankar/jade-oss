import type { Viewport } from "next";
import { SiteLight } from "@/components/site/SiteLight";
import styles from "./auth.module.css";

/** Light only, like the public site the visitor came from (Task 30). */
export const viewport: Viewport = { themeColor: "#f4f2ee", colorScheme: "light" };

/**
 * Sign-in, sign-up, first-run setup, onboarding and invites (Task 30; on the redesign's system in Task 9): the app's
 * tokens, the mark and wordmark, a Cal Sans title, one calm raised card on the stone ground. Light only
 * (lib/theme-script.ts lists these paths).
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={styles.ground}>
      <SiteLight />
      <main className={styles.page}>{children}</main>
    </div>
  );
}
