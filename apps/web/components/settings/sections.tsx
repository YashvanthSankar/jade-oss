"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, getAiSettings, removeAiKey, saveAiSettings, saveWorkspaceSettings, testAiConnection, workspaceSettings, type AiSettings } from "@/lib/api";
import { refreshRuns } from "@/lib/runCommands";
import {
  baseUrlMessage,
  formView,
  initialForm,
  KEY_PLACEHOLDER,
  MODEL_DESC,
  MODEL_MAX,
  MODEL_PLACEHOLDER,
  PROVIDER_LABEL,
  PROVIDERS,
  saveBody,
  SUGGESTED_MODELS,
  testBody,
  testRequestError,
  testResultState,
  withProvider,
  type AiForm,
  type TestState,
} from "@/lib/settings";
import { BaseUrlRow, TestConnection } from "@/components/AiSettingsParts";
import { useJade } from "@/lib/store";
import { ui, useUi } from "@/lib/ui";
import { useEscGuard } from "@/lib/escape";
import p from "@/components/pages.module.css";

/**
 * Settings sections moved here from the one long settings page (redesign Task 7), unchanged inside: the workspace's
 * AI (Ruling 35/38/43: provider, model, key, and a base URL for Custom; owner only, members read-only; the key is
 * write-only, only its last four characters come back) and the claim lease (Task 25).
 */

function saveError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 403) return "Only the workspace owner can change the AI key.";
    if (e.status === 400 && e.issues.includes("baseUrl")) return baseUrlMessage(e) ?? "Jade can't use that base URL.";
    if (e.status === 400 && e.issues.some((i) => i.includes("apiKey"))) return "Paste the API key for this provider.";
    if (e.status === 400) return "Jade couldn't save that. Check the model id and the key.";
    if (e.status === 0) return "Couldn't reach Jade. Try again.";
  }
  return "Couldn't save. Try again.";
}

export function AiSection() {
  const role = useJade((st) => st.role);
  const ai = useUi((u) => u.ai);
  const [form, setFormState] = useState<AiForm>(() => initialForm(ai));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [askRemove, setAskRemove] = useState(false);
  const [test, setTest] = useState<TestState>({ kind: "idle" });
  useEscGuard(askRemove, () => setAskRemove(false));
  useEscGuard(!askRemove && JSON.stringify(form) !== JSON.stringify(initialForm(ai)) && role === "owner");
  const keyRef = useRef<HTMLInputElement>(null);
  const synced = useRef(false);
  /** Bumped on every edit, so a Test connection answer for an older form is dropped. */
  const edits = useRef(0);

  useEffect(() => {
    getAiSettings()
      .then((r) => {
        ui.getState().setAi(r);
        if (!synced.current) setFormState(initialForm(r));
        synced.current = true;
      })
      .catch(() => setError("Couldn't load the AI settings. Try again in a moment."));
  }, []);

  /** Every edit clears an earlier Test connection result: it described the form as it was. */
  const setForm = (next: AiForm | ((f: AiForm) => AiForm)) => {
    setFormState(next);
    edits.current += 1;
    setTest({ kind: "idle" });
  };
  const view = formView(ai, role, form);
  const apply = (r: AiSettings | null) => {
    ui.getState().setAi(r);
    setForm(initialForm(r));
  };

  const save = async () => {
    if (!view.canSave || busy) return;
    setBusy(true);
    setError(null);
    setTest({ kind: "idle" }); // one message at a time in the footer
    try {
      apply(await saveAiSettings(saveBody(form)));
      setSaved(true);
      setTimeout(() => setSaved(false), 2400);
    } catch (e) {
      setError(saveError(e));
    } finally {
      setBusy(false);
    }
  };

  const runTest = async () => {
    if (!view.canTest || test.kind === "testing") return;
    const at = edits.current;
    setError(null);
    setSaved(false);
    setTest({ kind: "testing" });
    let next: TestState;
    try {
      next = testResultState(await testAiConnection(testBody(ai, role, form)));
    } catch (e) {
      next = { kind: "error", text: testRequestError(e) };
    }
    if (edits.current === at) setTest(next);
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await removeAiKey();
      // The server forgets provider and model with the key.
      apply({ provider: null, model: null, hasKey: false });
      setAskRemove(false);
    } catch (e) {
      setError(saveError(e));
    } finally {
      setBusy(false);
    }
  };

  if (view.readOnly) {
    return (
      <section className={p.section} aria-labelledby="ai-h">
        <h2 className={p.group} id="ai-h">
          Ask Jade
        </h2>
        <div className={p.row}>
          <div>
            <div className={p.label}>AI provider and model</div>
            <div className={p.desc}>Ask Jade answers with the workspace&apos;s own key. Only the owner can change it.</div>
          </div>
          <div className={p.ctrl}>
            <div className={p.value} data-testid="ai-status">
              {ai === null ? "…" : view.status}
            </div>
            {ai && !ai.hasKey && <div className={p.help}>Ask the workspace owner to add a key.</div>}
            {ai?.hasKey && ai.provider === "custom" && ai.baseUrl && <div className={p.help}>Through {ai.baseUrl}</div>}
          </div>
        </div>
      </section>
    );
  }

  const suggestions = SUGGESTED_MODELS[form.provider];
  return (
    <section className={p.section} aria-labelledby="ai-h">
      <h2 className={p.group} id="ai-h">
        Ask Jade
      </h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className={p.row}>
          <div>
            <div className={p.label} id="ai-provider">
              Provider
            </div>
            <div className={p.desc}>Bring your own key: Jade calls this provider for you and never shares the key.</div>
          </div>
          <div className={p.ctrl}>
            <div className={`${p.seg} ${p.segWrap}`} role="radiogroup" aria-labelledby="ai-provider">
              {PROVIDERS.map((pr) => (
                <button key={pr.id} type="button" role="radio" aria-checked={form.provider === pr.id} onClick={() => setForm((f) => withProvider(f, ai, pr.id))}>
                  {pr.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <BaseUrlRow mode={view.baseUrl} value={form.baseUrl} invalid={form.baseUrl.trim().length > 0 && !view.baseUrlOk} onChange={(baseUrl) => setForm((f) => ({ ...f, baseUrl }))} />
        <div className={p.row}>
          <div>
            <label className={p.label} htmlFor="ai-model">
              Model
            </label>
            <div className={p.desc}>{MODEL_DESC[form.provider]}</div>
          </div>
          <div className={p.ctrl}>
            <input
              id="ai-model"
              className={`${p.input} ${p.mono}`}
              value={form.model}
              placeholder={MODEL_PLACEHOLDER[form.provider]}
              onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
              aria-invalid={form.model.length > 0 && !view.modelOk}
              spellCheck={false}
              autoComplete="off"
              maxLength={MODEL_MAX}
            />
            {suggestions.length > 0 && (
              <div className={p.chips} role="group" aria-label="Suggested models">
                {suggestions.map((m) => (
                  <button key={m.id} type="button" className={p.chip} aria-pressed={form.model === m.id} onClick={() => setForm((f) => ({ ...f, model: m.id }))}>
                    {m.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className={p.row}>
          <div>
            <label className={p.label} htmlFor="ai-key">
              API key
            </label>
            <div className={p.desc}>Stored encrypted. Only its last four characters are ever shown again.</div>
          </div>
          <div className={p.ctrl}>
            {view.showHint ? (
              <div className={p.inline}>
                <span className={p.hint} data-testid="key-hint" aria-label={`Key ending in ${ai?.keyHint ?? ""}`}>
                  ••••{ai?.keyHint ?? ""}
                </span>
                {askRemove ? (
                  <span className={p.ask} role="group" aria-label="Remove the key">
                    <span>Remove it? Ask Jade stops until a new key is added.</span>
                    <button type="button" className={`btn ${p.dangerBtn}`} onClick={() => void remove()} disabled={busy}>
                      {busy ? "Removing…" : "Remove"}
                    </button>
                    <button type="button" className="btn" onClick={() => setAskRemove(false)} disabled={busy}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setForm((f) => ({ ...f, replacing: true }));
                        requestAnimationFrame(() => keyRef.current?.focus());
                      }}
                    >
                      Replace
                    </button>
                    <button type="button" className={`btn ${p.danger}`} onClick={() => setAskRemove(true)}>
                      Remove
                    </button>
                  </>
                )}
              </div>
            ) : (
              <>
                <input
                  id="ai-key"
                  ref={keyRef}
                  type="password"
                  className={`${p.input} ${p.mono}`}
                  value={form.apiKey}
                  placeholder={KEY_PLACEHOLDER[form.provider]}
                  onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
                  aria-invalid={form.apiKey.length > 0 && !view.keyOk}
                  autoComplete="new-password"
                  spellCheck={false}
                />
                {view.keyReason === "provider" && <div className={p.help}>A new provider needs its own key. Saving replaces the {PROVIDER_LABEL[ai!.provider!]} key.</div>}
                {view.keyReason === "baseUrl" && <div className={p.help}>A new base URL needs the key again, so the saved key never goes somewhere new.</div>}
                {form.replacing && (
                  <button type="button" className={p.textbtn} style={{ alignSelf: "flex-start" }} onClick={() => setForm((f) => ({ ...f, replacing: false, apiKey: "" }))}>
                    Keep the current key
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        <div className={p.foot}>
          {error && (
            <span className={p.err} role="alert">
              {error}
            </span>
          )}
          {saved && !error && (
            <span className={p.saved} role="status">
              Saved
            </span>
          )}
          <span className={p.help} data-testid="ai-status">
            {view.status}
          </span>
          <TestConnection state={test} disabled={!view.canTest || busy} onTest={() => void runTest()} />
          <button type="submit" className="btn primary" disabled={!view.canSave || busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </section>
  );
}

/** The claim lease choices (Task 25): from 15 minutes to a day. */
const LEASES = [15, 30, 60, 120, 240, 480, 1440];
const leaseLabel = (m: number) => (m < 60 ? `${m} min` : m === 1440 ? "1 day" : `${m / 60} h`);

/**
 * Agents (Task 25): how long a claim lasts without a call from its agent about the task. Owner only; everyone else
 * sees it. When it lapses the task goes back to the queue with a note on its timeline.
 */
export function LeaseSection({ role }: { role: string | null }) {
  const [lease, setLease] = useState<number | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    workspaceSettings()
      .then((r) => setLease(r.claimLeaseMinutes))
      .catch(() => {});
  }, []);
  if (lease === null || role === "agent") return null;
  const owner = role === "owner";
  const pick = async (m: number) => {
    if (m === lease) return;
    const was = lease;
    setLease(m);
    setSaved(false);
    setError(null);
    try {
      await saveWorkspaceSettings({ claimLeaseMinutes: m });
      setSaved(true);
      void refreshRuns();
    } catch {
      setLease(was);
      setError("Couldn't save. Try again.");
    }
  };
  return (
    <section className={p.section} aria-labelledby="agents-h" id="agents">
      <h2 className={p.group} id="agents-h">
        Claims and leases
      </h2>
      <div className={p.row}>
        <div>
          <div className={p.label} id="lease-label">
            Claim lease
          </div>
          <div className={p.desc}>
            How long an agent keeps a task with no call about it. Any call renews it. When it runs out, the task goes back to the queue with a note, so a crashed
            agent never leaves a task stuck.
          </div>
        </div>
        <div className={p.ctrl}>
          {owner ? (
            <div className={`${p.seg} ${p.segWrap}`} role="radiogroup" aria-labelledby="lease-label">
              {LEASES.map((m) => (
                <button key={m} type="button" role="radio" aria-checked={lease === m} onClick={() => void pick(m)}>
                  {leaseLabel(m)}
                </button>
              ))}
            </div>
          ) : (
            <div className={p.value}>{leaseLabel(lease)}</div>
          )}
          {owner && <div className={p.help}>A claim held right now picks up the new length the next time its agent calls.</div>}
          {saved && <div className={p.saved}>Saved.</div>}
          {error && (
            <div className={p.err} role="alert">
              {error}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

