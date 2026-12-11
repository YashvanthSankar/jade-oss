import { ApiError, type AiConfigBody, type AiProvider, type AiSettings, type AiTestResult, type Role } from "./api";

/**
 * The AI settings form (Ruling 27/35/38), as data. The owner picks a provider, a model id and pastes a key
 * (Custom also takes a base URL); members and viewers see what is set, read-only. After the key is removed
 * the server forgets provider and model too (both null), so the form starts again from Anthropic's
 * suggested model.
 */

export const PROVIDERS: { id: AiProvider; label: string }[] = [
  { id: "anthropic", label: "Anthropic" },
  { id: "openai", label: "OpenAI" },
  { id: "google", label: "Google" },
  { id: "openrouter", label: "OpenRouter" },
  { id: "custom", label: "Custom" },
];
export const PROVIDER_LABEL: Record<AiProvider, string> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", openrouter: "OpenRouter", custom: "Custom" };

/** OpenRouter's fixed base URL (the server's OPENROUTER_BASE_URL). */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const BASE_URL_EXAMPLES = ["https://api.together.xyz/v1", "https://<your-litellm>/v1"];

/** Anthropic's suggested models (the first is the default). The others: the owner types the id. */
export const SUGGESTED_MODELS: Record<AiProvider, { id: string; label: string }[]> = {
  anthropic: [
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
    { id: "claude-opus-5-5", label: "Opus 5.5" },
    { id: "claude-haiku-5-5", label: "Haiku 5.5" },
  ],
  openai: [],
  google: [],
  openrouter: [],
  custom: [],
};
export const MODEL_PLACEHOLDER: Record<AiProvider, string> = {
  anthropic: "claude-sonnet-5-5",
  openai: "Model id, for example gpt-5",
  google: "Model id, for example gemini-2.5-pro",
  openrouter: "Model id, for example anthropic/claude-sonnet-5-5",
  custom: "Model id, for example meta-llama/Llama-3.3-70B-Instruct-Turbo",
};
/** What the Model row says under its label. */
export const MODEL_DESC: Record<AiProvider, string> = {
  anthropic: "Sonnet is a good balance of speed and care.",
  openai: "The OpenAI model id, exactly as they name it.",
  google: "The Google model id, exactly as they name it.",
  openrouter: "The OpenRouter model id, such as anthropic/claude-sonnet-5-5 or openai/gpt-5. Pick one that supports tool calls.",
  custom: "The model id your provider expects. It must support tool calls (function calling), or Ask Jade can't change anything.",
};
export const KEY_PLACEHOLDER: Record<AiProvider, string> = {
  anthropic: "sk-ant-…",
  openai: "sk-…",
  google: "Your Gemini API key",
  openrouter: "sk-or-…",
  custom: "Your provider's API key",
};

/** The same rules as the server (PUT /v1/ai). */
export const MODEL_MAX = 200;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;
export const validModel = (m: string) => m.trim().length > 0 && m.trim().length <= MODEL_MAX && MODEL_RE.test(m.trim());
/** Trimmed, without trailing slashes: how the server stores a base URL. */
export const normBaseUrl = (u: string) => u.trim().replace(/\/+$/, "");
/**
 * A first check of a base URL (the server has the final word, with the private-address rules): https, or
 * http only for localhost / 127.0.0.1; no credentials, query or fragment.
 */
export function validBaseUrl(raw: string): boolean {
  const t = raw.trim();
  if (!t || t.length > 500) return false;
  try {
    const u = new URL(t);
    if (u.username || u.password || u.search || u.hash) return false;
    if (u.protocol === "https:") return u.hostname.length > 0;
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}
export const validKey = (k: string) => k.trim().length >= 8 && k.trim().length <= 1000 && !/\s/.test(k.trim());

export interface AiForm {
  provider: AiProvider;
  model: string;
  apiKey: string;
  /** Custom only. */
  baseUrl: string;
  /** The owner pressed Replace on a stored key. */
  replacing: boolean;
}

export function defaultModel(p: AiProvider): string {
  return SUGGESTED_MODELS[p][0]?.id ?? "";
}

export function initialForm(s: AiSettings | null): AiForm {
  const provider = s?.provider ?? "anthropic";
  return { provider, model: s?.model ?? defaultModel(provider), apiKey: "", baseUrl: provider === "custom" ? (s?.baseUrl ?? "") : "", replacing: false };
}

/** Switching provider: a stored model id only fits its own provider. A typed base URL is kept. */
export function withProvider(f: AiForm, s: AiSettings | null, provider: AiProvider): AiForm {
  const model = provider === s?.provider && s.model ? s.model : defaultModel(provider);
  const baseUrl = provider === "custom" && !f.baseUrl && s?.provider === "custom" ? (s.baseUrl ?? "") : f.baseUrl;
  return { ...f, provider, model, baseUrl };
}

export interface FormView {
  /** Members and viewers: read-only. */
  readOnly: boolean;
  /** "edit": Custom's Base URL field; "preset": OpenRouter's fixed URL, shown; "none": no Base URL row. */
  baseUrl: "edit" | "preset" | "none";
  /** A key is stored and the owner isn't replacing it: show the hint with Replace / Remove. */
  showHint: boolean;
  /** The key field is shown and must be filled to save. */
  needsKey: boolean;
  /** Why a stored key can't be kept: another provider, or a new base URL (the key never goes somewhere new unasked). */
  keyReason: "provider" | "baseUrl" | null;
  modelOk: boolean;
  keyOk: boolean;
  baseUrlOk: boolean;
  dirty: boolean;
  canSave: boolean;
  /** Test connection: what is saved (nothing changed) or the form as it stands, once it is complete. */
  canTest: boolean;
  /** What the summary line says is set now. */
  status: string;
}

export function formView(s: AiSettings | null, role: Role | null, f: AiForm): FormView {
  const readOnly = role !== "owner";
  const stored = !!s?.hasKey;
  const custom = f.provider === "custom";
  const sameProvider = stored && s?.provider === f.provider;
  const sameUrl = !custom || normBaseUrl(f.baseUrl) === normBaseUrl(s?.baseUrl ?? "");
  const keyReason = !stored ? null : !sameProvider ? "provider" : !sameUrl ? "baseUrl" : null;
  const sameTarget = sameProvider && sameUrl;
  const needsKey = !sameTarget || f.replacing;
  const showHint = sameTarget && !f.replacing;
  const modelOk = validModel(f.model);
  const keyOk = !needsKey || validKey(f.apiKey);
  const baseUrlOk = !custom || validBaseUrl(f.baseUrl);
  const dirty = f.provider !== s?.provider || f.model.trim() !== (s?.model ?? "") || f.apiKey.trim() !== "" || (custom && !sameUrl);
  const status =
    stored && s?.provider && s.model ? `${PROVIDER_LABEL[s.provider]} · ${s.model}` : s?.provider && s.model ? `${PROVIDER_LABEL[s.provider]} · no key` : "Not set up";
  const complete = !readOnly && modelOk && keyOk && baseUrlOk;
  return {
    readOnly,
    baseUrl: custom ? "edit" : f.provider === "openrouter" ? "preset" : "none",
    showHint,
    needsKey,
    keyReason,
    modelOk,
    keyOk,
    baseUrlOk,
    dirty,
    canSave: complete && dirty,
    canTest: complete && (dirty || stored),
    status,
  };
}

/** The PUT body: the key only when one was typed; the base URL only for Custom. */
export function saveBody(f: AiForm): AiConfigBody {
  const body: AiConfigBody = { provider: f.provider, model: f.model.trim() };
  const key = f.apiKey.trim();
  if (key) body.apiKey = key;
  if (f.provider === "custom") body.baseUrl = normBaseUrl(f.baseUrl);
  return body;
}

/** POST /v1/ai/test: nothing (test what is saved) unless the form has unsaved changes. */
export function testBody(s: AiSettings | null, role: Role | null, f: AiForm): AiConfigBody | undefined {
  return formView(s, role, f).dirty ? saveBody(f) : undefined;
}

export type TestState = { kind: "idle" } | { kind: "testing" } | { kind: "ok"; model: string } | { kind: "error"; text: string };

export function testResultState(r: AiTestResult): TestState {
  return r.ok ? { kind: "ok", model: r.model } : { kind: "error", text: r.error };
}

/** Plain words for a Test connection request that didn't get as far as the provider. */
export function testRequestError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429) return "Too many tests in a minute. Wait a moment and try again.";
    if (e.status === 403) return "Only the workspace owner can test the AI key.";
    if (e.status === 409) return "Add a key first.";
    if (e.status === 400 && e.issues.includes("baseUrl")) return baseUrlMessage(e) ?? "Jade can't use that base URL.";
    if (e.status === 400 && e.issues.some((i) => i.includes("apiKey"))) return "Paste the API key to test a new provider or base URL.";
    if (e.status === 400) return "Check the model id and the key.";
    if (e.status === 0) return "Couldn't reach Jade. Try again.";
  }
  return "Couldn't run the test. Try again.";
}

/** The server's plain reason for refusing a base URL (it never echoes the URL). */
export function baseUrlMessage(e: ApiError): string | null {
  const m = (e.body as { message?: unknown } | null)?.message;
  return typeof m === "string" && m.length < 200 ? m : null;
}
