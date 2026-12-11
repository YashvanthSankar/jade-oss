import { APICallError, RetryError, StreamProviderError } from "ai";
import { BlockedUrlError, PRIVATE_ADDRESS, hostOf } from "./baseUrl.js";
import { type AiModelConfig, PROVIDER_LABEL } from "./providers.js";

/**
 * Provider failures in plain words. The provider's own message and body are never used (they can echo
 * the key, or carry internal detail); only the status code, our own BlockedUrlError and network error
 * codes are read.
 */

type Cfg = Pick<AiModelConfig, "provider" | "model"> & { baseUrl?: string };

export type ProviderFailure =
  | { kind: "blocked" }
  | { kind: "unreachable" }
  | { kind: "timeout" }
  | { kind: "status"; status: number | undefined };

const NETWORK_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPROTO",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** The error and everything it wraps (cause, RetryError's attempts, AggregateError's errors). */
function* chain(err: unknown): Generator<unknown> {
  const seen = new Set<unknown>();
  const queue = [err];
  while (queue.length) {
    const e = queue.shift();
    if (e == null || seen.has(e) || seen.size > 20) continue;
    seen.add(e);
    yield e;
    if (typeof e !== "object") continue;
    if (RetryError.isInstance(e)) queue.push(e.lastError, ...e.errors);
    const o = e as { cause?: unknown; errors?: unknown };
    queue.push(o.cause);
    if (Array.isArray(o.errors)) queue.push(...o.errors);
  }
}

export function statusOf(err: unknown): number | undefined {
  for (const e of chain(err)) if ((APICallError.isInstance(e) || StreamProviderError.isInstance(e)) && e.statusCode) return e.statusCode;
  return undefined;
}

/** True when the error came from talking to the provider (not a bug of ours). */
export function isProviderError(err: unknown): boolean {
  for (const e of chain(err)) if (APICallError.isInstance(e) || StreamProviderError.isInstance(e) || e instanceof BlockedUrlError) return true;
  return false;
}

export function classify(err: unknown): ProviderFailure {
  const all = [...chain(err)];
  if (all.some((e) => e instanceof BlockedUrlError)) return { kind: "blocked" };
  const status = statusOf(err);
  if (status) return { kind: "status", status };
  if (all.some((e) => NETWORK_CODES.has(String((e as { code?: unknown } | null)?.code ?? "")))) return { kind: "unreachable" };
  if (all.some((e) => ["TimeoutError", "AbortError"].includes((e as Error | null)?.name ?? ""))) return { kind: "timeout" };
  return { kind: "status", status: undefined };
}

const compatible = (cfg: Cfg) => cfg.provider === "openrouter" || cfg.provider === "custom";
/** Starts a sentence: "OpenRouter", "The custom provider". */
const subject = (cfg: Cfg) => (cfg.provider === "custom" ? "The custom provider" : PROVIDER_LABEL[cfg.provider]);
const where = (cfg: Cfg) => (cfg.provider === "custom" ? (hostOf(cfg.baseUrl ?? null) ?? "the custom provider") : PROVIDER_LABEL[cfg.provider]);

/** For the chat, which anyone in the workspace may be using: points at the owner and Settings. */
export function cleanProviderError(cfg: Cfg, err: unknown): string {
  const f = classify(err);
  const label = PROVIDER_LABEL[cfg.provider];
  if (f.kind === "blocked") return `${PRIVATE_ADDRESS} The owner can change it in Settings.`;
  if (f.kind === "unreachable" && cfg.provider === "custom") return `Jade couldn't reach ${where(cfg)}. The owner can check the base URL in Settings.`;
  const status = f.kind === "status" ? f.status : undefined;
  if (status === 401 || status === 403) return `Your ${label} key was rejected. The owner can update it in Settings.`;
  if ((status === 404 || status === 400) && compatible(cfg))
    return `${subject(cfg)} couldn't use the model "${cfg.model}". The owner can check the model id, and that it supports tool calls, in Settings.`;
  if (status === 404) return `${label} doesn't know the model "${cfg.model}". The owner can change it in Settings.`;
  if (status === 429) return `${subject(cfg)} is rate limiting this key. Try again in a minute.`;
  return `${subject(cfg)} is unavailable right now. Try again in a moment.`;
}

/** For Test connection in Settings: the owner is the one reading, with the form in front of them. */
export function testErrorText(cfg: Cfg, err: unknown): string {
  const f = classify(err);
  const label = PROVIDER_LABEL[cfg.provider];
  const custom = cfg.provider === "custom";
  if (f.kind === "blocked") return PRIVATE_ADDRESS;
  if (f.kind === "unreachable") return custom ? `Jade couldn't reach ${where(cfg)}. Check the base URL.` : `Jade couldn't reach ${label}. Try again in a moment.`;
  if (f.kind === "timeout") return `${subject(cfg)} didn't answer in time. ${custom ? "Check the base URL, or try again." : "Try again in a moment."}`;
  const status = f.status;
  if (status === 401 || status === 403) return `Your ${label} key was rejected. Check the key and try again.`;
  if ((status === 404 || status === 400) && compatible(cfg))
    return `${subject(cfg)} couldn't use the model "${cfg.model}". Check the model id, and that the model supports tool calls.`;
  if (status === 404) return `${label} doesn't know the model "${cfg.model}". Check the model id.`;
  if (status === 400) return `${label} turned the request down. Check the model id.`;
  if (status === 429) return `${subject(cfg)} is rate limiting this key. Try again in a minute.`;
  return `${subject(cfg)} is unavailable right now. Try again in a moment.`;
}

/** One safe log line: provider, kind, error name and status. Never a message, body, URL or key. */
export function logLine(prefix: string, cfg: Pick<AiModelConfig, "provider">, err: unknown): string {
  const f = classify(err);
  const name = (err as Error | null)?.name ?? "-";
  return `${prefix} provider=${cfg.provider} kind=${f.kind} name=${name} status=${f.kind === "status" ? (f.status ?? "-") : "-"}`;
}
