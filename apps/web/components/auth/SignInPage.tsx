"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api, authConfig, setupStatus, type AuthConfig } from "@/lib/api";
import { googleErrorText } from "@/lib/accounts";
import { afterSignIn, rememberConnect, safeConnectNext } from "@/lib/connect";
import styles from "@/app/(auth)/auth.module.css";
import { EmailCodeFlow } from "./EmailCodeFlow";
import { AuthMark } from "@/components/auth/AuthMark";

/**
 * /signin and /signup (Task 26): Google (when configured) and an email code. Sign-up is the same flow with other
 * words, on a hosted server only (a self-hosted /signup goes to /signin). A password lives on /login.
 */
export function SignInPage({ mode }: { mode: "signin" | "signup" }) {
  const router = useRouter();
  const params = useSearchParams();
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const googleError = googleErrorText(params.get("error"));

  useEffect(() => {
    document.title = mode === "signup" ? "Jade · Create your workspace" : "Jade · Sign in";
  }, [mode]);

  // Back to /connect after Google or onboarding too (they drop the query): remember it for this tab.
  useEffect(() => {
    const next = safeConnectNext(params.get("next"));
    if (next) rememberConnect(next);
  }, [params]);

  useEffect(() => {
    let live = true;
    (async () => {
      const [cfg, setup] = await Promise.all([authConfig().catch(() => null), setupStatus().catch(() => null)]);
      if (!live) return;
      if (setup?.needed) return router.replace("/setup");
      if (cfg && mode === "signup" && !cfg.hosted) return router.replace("/signin");
      // Nothing but a password here: that's the /login page.
      if (cfg && !cfg.methods.email && !cfg.methods.google) return router.replace("/login");
      setConfig(cfg ?? { hosted: false, methods: { password: true, email: true, google: false } });
      // Already signed in → the app.
      await api.get("/auth/me").then(
        () => live && router.replace(afterSignIn(params, "/now")),
        () => {},
      );
    })();
    return () => {
      live = false;
    };
  }, [mode, router, params]);

  return (
    <div className={styles.card}>
      <AuthMark />
      <h1 className={styles.title}>{mode === "signup" ? "Create your Jade workspace" : "Sign in"}</h1>
      <p className={styles.sub}>{mode === "signup" ? "Start with your email. We'll send you a code, no password needed." : "Welcome back."}</p>
      {config && (
        <EmailCodeFlow
          mode={mode}
          google={config.methods.google}
          emailEnabled={config.methods.email}
          initialError={googleError}
          onDone={(r) => router.replace(r.next === "/onboarding" ? "/onboarding" : afterSignIn(params, "/now"))}
        />
      )}
      {config && mode === "signup" && (
        <p className={styles.sub} data-testid="signup-legal" style={{ fontSize: 13, marginTop: 14 }}>
          By continuing you agree to the <Link className={styles.link} href="/terms">Terms</Link> and <Link className={styles.link} href="/privacy">Privacy policy</Link>.
        </p>
      )}
      {config && (
        <div className={styles.foot}>
          {mode === "signin" ? (
            <>
              {config.hosted && (
                <span>
                  New to Jade? <Link className={styles.link} href="/signup">Create a workspace</Link>
                </span>
              )}
              <Link className={styles.link} href="/login">
                Sign in with a password
              </Link>
            </>
          ) : (
            <span>
              Already have an account? <Link className={styles.link} href="/signin">Sign in</Link>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
