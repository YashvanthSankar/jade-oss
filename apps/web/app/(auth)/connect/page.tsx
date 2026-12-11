"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AlertIcon } from "@/components/Icons";
import { signedOutPath } from "@/lib/account";
import { ApiError, account } from "@/lib/api";
import { type ApproveResult, type ConnectRequest, TOOL_NAME, approveConnect, connectRequest, denyConnect, forgetConnectNext, rememberConnect } from "@/lib/connect";
import styles from "../auth.module.css";

/**
 * /connect (Task 35): a person approves `npx jadectl connect` once per machine. Signed in only (else sign in, then
 * back here). Shows the code to compare with the terminal, the machine, the tools; defaults to all projects including
 * future ones, read and write, so every repo on the machine works with no further approval.
 */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <ConnectPage />
    </Suspense>
  );
}

type State =
  | { kind: "loading" }
  | { kind: "enter" }
  | { kind: "missing" }
  | { kind: "ready"; data: ConnectRequest }
  | { kind: "approved"; result: ApproveResult }
  | { kind: "denied" };

const ROLE_REASON: Record<string, string> = {
  viewer: "You're a viewer here, so you can't connect agents.",
  read_only: "This workspace is on Free, where only its owner can make changes.",
};

function ConnectPage() {
  const router = useRouter();
  const params = useSearchParams();
  const code = (params.get("code") ?? "").trim().toUpperCase();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [typed, setTyped] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [all, setAll] = useState(true);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [write, setWrite] = useState(true);
  const [busy, setBusy] = useState(false);
  /** From another network: the code as the person types it from their own terminal (never prefilled). */
  const [typedCode, setTypedCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Jade · Connect agents";
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      const here = code ? `/connect?code=${encodeURIComponent(code)}` : "/connect";
      try {
        await account();
        forgetConnectNext();
      } catch (e) {
        if (!live) return;
        if (e instanceof ApiError && e.status === 401) {
          rememberConnect(here);
          const to = await signedOutPath();
          return router.replace(`${to}?next=${encodeURIComponent(here)}`);
        }
      }
      if (!code) return live && setState({ kind: "enter" });
      try {
        const data = await connectRequest(code);
        if (!live) return;
        const first = data.workspaces.find((w) => w.active && w.canApprove) ?? data.workspaces.find((w) => w.canApprove) ?? data.workspaces[0];
        setWorkspaceId(first?.id ?? "");
        setState({ kind: "ready", data });
      } catch (e) {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setState({ kind: "missing" });
        else if (e instanceof ApiError && e.status === 429) setError(`Too many tries. Wait ${e.retryAfter ?? 60} seconds, then reload.`);
        else setError("Jade's server isn't answering. Reload to try again.");
      }
    })();
    return () => {
      live = false;
    };
  }, [code, router]);

  if (state.kind === "loading") {
    return (
      <div className={styles.card}>
        <a className={styles.mark} href="/" aria-label="Jade home">Jade</a>
        <h1 className={styles.title}>Connect agents</h1>
        {error ? <Err text={error} /> : <p className={styles.sub}>Checking the code…</p>}
      </div>
    );
  }

  if (state.kind === "enter") {
    return (
      <div className={styles.card}>
        <a className={styles.mark} href="/" aria-label="Jade home">Jade</a>
        <h1 className={styles.title}>Connect agents</h1>
        <p className={styles.sub}>Enter the code your terminal shows after <code>npx jadectl connect</code>.</p>
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) router.replace(`/connect?code=${encodeURIComponent(typed.trim().toUpperCase())}`);
          }}
        >
          <div className={styles.field}>
            <label className={styles.label} htmlFor="code">Code</label>
            <input id="code" className={`${styles.input} ${styles.mono}`} placeholder="XXXX-XXXX" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
          </div>
          <button className={styles.submit} type="submit">Continue</button>
        </form>
      </div>
    );
  }

  if (state.kind === "missing") {
    return (
      <div className={styles.card} data-testid="connect-missing">
        <a className={styles.mark} href="/" aria-label="Jade home">Jade</a>
        <h1 className={styles.title}>This code isn&rsquo;t valid</h1>
        <p className={styles.sub}>It may have expired (codes last 10 minutes) or been used already. Run <code>npx jadectl connect</code> again for a new one.</p>
      </div>
    );
  }

  if (state.kind === "denied") {
    return (
      <div className={styles.card} data-testid="connect-denied">
        <a className={styles.mark} href="/" aria-label="Jade home">Jade</a>
        <h1 className={styles.title}>Not connected</h1>
        <p className={styles.sub}>No keys were made. The terminal will say it was denied.</p>
      </div>
    );
  }

  if (state.kind === "approved") {
    const r = state.result;
    return (
      <div className={styles.card} data-testid="connect-approved">
        <a className={styles.mark} href="/" aria-label="Jade home">Jade</a>
        <h1 className={styles.title}>Connected</h1>
        <p className={styles.sub}>Go back to your terminal on <b>{r.hostname}</b>: it finishes setting up by itself.</p>
        <ul className={styles.toolList}>
          {r.created.map((k) => (
            <li key={k.keyId}>
              <span className={styles.tick} aria-hidden>✓</span> {k.name}
            </li>
          ))}
        </ul>
        {r.skipped.length > 0 && (
          <div className={styles.note} data-testid="connect-skipped" style={{ marginTop: 16 }}>
            <b>Skipped: {r.skipped.map((s) => s.name).join(", ")}.</b> {r.skipped[0]!.message}{" "}
            <a className={styles.link} href={r.upgradeUrl}>See plans</a>
          </div>
        )}
        <p className={styles.sub} style={{ fontSize: 13.5 }}>The keys are listed on the Agents page, where you can edit or revoke them.</p>
      </div>
    );
  }

  const { request, workspaces, upgradeUrl } = state.data;
  const ws = workspaces.find((w) => w.id === workspaceId);
  const tools = request.tools.map((t) => TOOL_NAME[t] ?? t);
  const willSkip = ws && ws.keysLeft !== null && ws.keysLeft < request.tools.length ? request.tools.slice(ws.keysLeft).map((t) => TOOL_NAME[t] ?? t) : [];
  const typedOk = request.sameNetwork || typedCode.toUpperCase().replace(/[\s-]/g, "").length === 8;
  const canApprove = !!ws?.canApprove && (all || chosen.size > 0) && ws.keysLeft !== 0 && typedOk;

  async function approve() {
    if (!ws || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await approveConnect({
        code: request.code,
        ...(request.sameNetwork ? {} : { confirmCode: typedCode.trim() }),
        workspaceId: ws.id,
        ...(all ? { allProjects: true } : { projectIds: [...chosen] }),
        scopes: write ? ["tasks:read", "tasks:write"] : ["tasks:read"],
      });
      setState({ kind: "approved", result });
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.status === 404) setState({ kind: "missing" });
      else if (e instanceof ApiError && e.issues.includes("confirmCode")) setError("That isn't the code your terminal shows. Check it and type it again.");
      else if (e instanceof ApiError && e.code === "plan_limit") setError("Free includes 2 agent keys and both are in use. Revoke one on the Agents page, or upgrade.");
      else if (e instanceof ApiError && (e.status === 403 || e.status === 402)) setError("You can't connect agents in this workspace.");
      else if (e instanceof ApiError && e.status === 429) setError(`Too many tries. Wait ${e.retryAfter ?? 60} seconds.`);
      else setError("Something went wrong on the server. Try again.");
    }
  }

  async function deny() {
    if (busy) return;
    setBusy(true);
    await denyConnect(request.code).catch(() => {});
    setState({ kind: "denied" });
  }

  return (
    <div className={styles.card} data-testid="connect-card">
      <a className={styles.mark} href="/" aria-label="Jade home">Jade</a>
      <h1 className={styles.title}>Connect agents on this computer?</h1>
      <p className={styles.sub} data-testid="connect-host">
        Computer name <span className={styles.hint}>(reported by the computer)</span>: <b>{request.hostname}</b>
      </p>
      <p className={styles.sub}>
        {tools.length > 1 ? `${tools.slice(0, -1).join(", ")} and ${tools.at(-1)}` : tools[0]} will get {tools.length === 1 ? "a key" : "a key each"} to work from your Jade tasks.{" "}
        {request.sameNetwork ? "Check that your terminal shows this code:" : "Type the code your terminal shows:"}
      </p>
      {request.sameNetwork ? (
        <div className={styles.userCode} data-testid="connect-code">{request.code}</div>
      ) : (
        <>
          <div className={styles.error} role="alert" data-testid="connect-other-network" style={{ marginTop: 14 }}>
            <AlertIcon />
            <span>This request came from a different network than yours. Only approve a command you just ran on this computer.</span>
          </div>
          <div className={styles.field} style={{ marginTop: 14 }}>
            <label className={styles.label} htmlFor="typed-code">Code from your terminal</label>
            <input
              id="typed-code"
              className={`${styles.input} ${styles.mono}`}
              placeholder="XXXX-XXXX"
              autoComplete="off"
              spellCheck={false}
              value={typedCode}
              onChange={(e) => setTypedCode(e.target.value)}
            />
          </div>
        </>
      )}
      <p className={styles.hint} style={{ marginTop: 10 }}>Only approve if you ran <code>jadectl connect</code> yourself just now. Someone who sent you this link would get keys to your workspace.</p>
      <div className={styles.form}>
        {workspaces.length > 1 && (
          <div className={styles.field}>
            <label className={styles.label} htmlFor="ws">Workspace</label>
            <select id="ws" className={styles.input} value={workspaceId} onChange={(e) => { setWorkspaceId(e.target.value); setChosen(new Set()); }}>
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
          </div>
        )}
        {ws && !ws.canApprove && <Err text={ROLE_REASON[ws.reason ?? ""] ?? "You can't connect agents here."} />}
        <fieldset className={styles.field}>
          <legend className={styles.label}>Projects</legend>
          <label className={styles.choice}>
            <input type="radio" name="projects" checked={all} onChange={() => setAll(true)} /> All projects, including future ones
          </label>
          <label className={styles.choice}>
            <input type="radio" name="projects" checked={!all} onChange={() => setAll(false)} /> Chosen projects
          </label>
          {!all && (
            <div className={styles.picks}>
              {(ws?.projects ?? []).map((p) => (
                <label key={p.id} className={styles.choice}>
                  <input
                    type="checkbox"
                    checked={chosen.has(p.id)}
                    onChange={(e) => {
                      const next = new Set(chosen);
                      if (e.target.checked) next.add(p.id);
                      else next.delete(p.id);
                      setChosen(next);
                    }}
                  />{" "}
                  <span className={styles.pkey}>{p.key}</span> {p.name}
                </label>
              ))}
              {!ws?.projects.length && <span className={styles.hint}>No projects yet.</span>}
            </div>
          )}
        </fieldset>
        <fieldset className={styles.field}>
          <legend className={styles.label}>Access</legend>
          <label className={styles.choice}>
            <input type="radio" name="access" checked={write} onChange={() => setWrite(true)} /> Read and write: take and finish tasks
          </label>
          <label className={styles.choice}>
            <input type="radio" name="access" checked={!write} onChange={() => setWrite(false)} /> Read only
          </label>
        </fieldset>
        {ws?.keysLeft === 0 ? (
          <div className={styles.note}>
            Free includes 2 agent keys and both are in use. Revoke one on the Agents page, or <a className={styles.link} href={upgradeUrl}>upgrade</a>.
          </div>
        ) : (
          willSkip.length > 0 && (
            <div className={styles.note} data-testid="connect-will-skip">
              Free includes 2 agent keys, so {willSkip.join(" and ")} won&rsquo;t be connected. <a className={styles.link} href={upgradeUrl}>See plans</a>
            </div>
          )
        )}
        {error && <Err text={error} />}
        <div className={styles.actions}>
          <button className={styles.submit} type="button" onClick={approve} disabled={!canApprove || busy}>
            {busy ? "Connecting…" : "Approve"}
          </button>
          <button className={styles.skip} type="button" onClick={deny} disabled={busy}>
            Deny
          </button>
        </div>
      </div>
    </div>
  );
}

function Err({ text }: { text: string }) {
  return (
    <div className={styles.error} role="alert">
      <AlertIcon />
      <span>{text}</span>
    </div>
  );
}
