"use client";

import { BASE_URL_EXAMPLES, OPENROUTER_BASE_URL, type FormView, type TestState } from "@/lib/settings";
import p from "./pages.module.css";

/**
 * Pieces of the Ask Jade settings form (Ruling 38): the Base URL row (Custom types one; OpenRouter's is
 * preset and shown; the others have none) and Test connection with its inline result.
 */

export function BaseUrlRow({ mode, value, invalid, onChange }: { mode: FormView["baseUrl"]; value: string; invalid: boolean; onChange: (v: string) => void }) {
  if (mode === "none") return null;
  if (mode === "preset") {
    return (
      <div className={p.row} data-testid="base-url-row">
        <div>
          <div className={p.label}>Base URL</div>
          <div className={p.desc}>Preset for OpenRouter.</div>
        </div>
        <div className={p.ctrl}>
          <div className={`${p.value} mono`} data-testid="base-url-preset">
            {OPENROUTER_BASE_URL}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className={p.row} data-testid="base-url-row">
      <div>
        <label className={p.label} htmlFor="ai-base-url">
          Base URL
        </label>
        <div className={p.desc}>Any OpenAI-compatible API: a router, a hosted model or your own server. Jade calls public https addresses only.</div>
      </div>
      <div className={p.ctrl}>
        <input
          id="ai-base-url"
          className={`${p.input} ${p.mono}`}
          value={value}
          placeholder={BASE_URL_EXAMPLES[0]}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid}
          aria-describedby="ai-base-url-help"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          maxLength={500}
        />
        <div className={p.help} id="ai-base-url-help">
          For example <span className={p.ex}>{BASE_URL_EXAMPLES[0]}</span> or <span className={p.ex}>{BASE_URL_EXAMPLES[1]}</span>
        </div>
      </div>
    </div>
  );
}

export function TestConnection({ state, disabled, onTest }: { state: TestState; disabled: boolean; onTest: () => void }) {
  const testing = state.kind === "testing";
  return (
    <>
      {state.kind === "ok" && (
        <span className={p.ok} role="status" data-testid="ai-test-result">
          Connected · {state.model}
        </span>
      )}
      {state.kind === "error" && (
        <span className={p.err} role="alert" data-testid="ai-test-result">
          {state.text}
        </span>
      )}
      <button type="button" className="btn" onClick={onTest} disabled={disabled || testing} aria-busy={testing}>
        {testing ? "Testing…" : "Test connection"}
      </button>
    </>
  );
}
