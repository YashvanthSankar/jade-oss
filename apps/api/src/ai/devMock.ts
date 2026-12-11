import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { AiModelFactory } from "./providers.js";

/**
 * A scripted stand-in for the AI provider, for the e2e run and local demos only. It never calls a
 * provider and never sees a key. It turns on with JADE_AI_MOCK=1 and NEVER in production: see
 * devMockEnabled in providers.ts. server.ts imports this file only when that says yes, so a production
 * process never even loads it.
 *
 * What it understands (the last user message, case-insensitive):
 *   "add <title> to <KEY>"   → create_task
 *   "delete <REF>"           → delete_task (the server answers needsConfirmation)
 *   "yes…" / "confirmed…"    → repeats the last call that needed confirmation, with confirmed: true
 *   "no…" / "cancel…"        → leaves it
 *   anything else            → a short reply streamed word by word (slowly for "slow")
 * After a tool result it says what happened in one sentence.
 * A key containing "reject" gets a 401, as a provider would answer a bad key (for Test connection).
 */

type Chunk = Record<string, unknown>;
type PromptPart = { type: string; text?: string; toolCallId?: string; toolName?: string; input?: unknown; output?: { type: string; value?: unknown } };
type PromptMessage = { role: string; content: string | PromptPart[] };

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const finish = (reason: "stop" | "tool-calls"): Chunk => ({ type: "finish", finishReason: { unified: reason, raw: undefined }, usage });

function words(text: string): Chunk[] {
  const parts = text.split(/(?<= )/);
  return [{ type: "text-start", id: "t" }, ...parts.map((delta) => ({ type: "text-delta", id: "t", delta })), { type: "text-end", id: "t" }, finish("stop")];
}

let seq = 0;
const call = (toolName: string, input: unknown): Chunk[] => [
  { type: "tool-call", toolCallId: `mock-${Date.now().toString(36)}-${++seq}`, toolName, input: JSON.stringify(input) },
  finish("tool-calls"),
];

const parts = (m: PromptMessage): PromptPart[] => (typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content);
const outputOf = (p: PromptPart): Record<string, unknown> | null => {
  const v = p.output?.value;
  if (p.output?.type === "json" && v && typeof v === "object") return v as Record<string, unknown>;
  if (p.output?.type === "text" && typeof v === "string") {
    try {
      return JSON.parse(v) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
};

/** The call to repeat on "yes": the most recent tool call whose result asked for confirmation. */
function lastAsked(prompt: PromptMessage[]): { toolName: string; input: Record<string, unknown> } | null {
  const calls = new Map<string, { toolName: string; input: Record<string, unknown> }>();
  let found: { toolName: string; input: Record<string, unknown> } | null = null;
  for (const m of prompt) {
    for (const p of parts(m)) {
      if (p.type === "tool-call" && p.toolCallId && p.toolName) {
        const input = typeof p.input === "string" ? (JSON.parse(p.input) as Record<string, unknown>) : ((p.input ?? {}) as Record<string, unknown>);
        calls.set(p.toolCallId, { toolName: p.toolName, input });
      }
      if (p.type === "tool-result" && p.toolCallId && outputOf(p)?.needsConfirmation === true) found = calls.get(p.toolCallId) ?? found;
    }
  }
  return found;
}

export function script(prompt: PromptMessage[]): { chunks: Chunk[]; delay: number } {
  const last = prompt[prompt.length - 1];
  if (last?.role === "tool") {
    const out = outputOf(parts(last).find((p) => p.type === "tool-result") ?? { type: "x" });
    // Slowly, so the e2e can see Confirm wait ("Finishing…") until the reply is saved.
    if (out?.needsConfirmation) return { chunks: words(`${String(out.summary)} Press Confirm to go ahead.`), delay: 120 };
    if (typeof out?.groupId === "string") return { chunks: words(`Done. ${String(out.summary)}.`), delay: 15 };
    return { chunks: words(`That didn't work: ${String(out?.message ?? "something went wrong")}`), delay: 15 };
  }
  const text = last && last.role === "user" ? parts(last).map((p) => p.text ?? "").join(" ").trim() : "";
  const add = /^add (.+?) to ([A-Za-z][A-Za-z0-9]{1,4})\.?$/i.exec(text);
  if (add) return { chunks: call("create_task", { projectKey: add[2]!.toUpperCase(), title: add[1]! }), delay: 0 };
  const del = /^delete ([A-Za-z][A-Za-z0-9]{1,4}-\d+)\.?$/i.exec(text);
  if (del) return { chunks: call("delete_task", { refs: [del[1]!.toUpperCase()] }), delay: 0 };
  if (/^(yes|yep|ok|confirmed|go ahead)\b/i.test(text)) {
    const again = lastAsked(prompt);
    if (again) return { chunks: call(again.toolName, { ...again.input, confirmed: true }), delay: 0 };
    return { chunks: words("There's nothing waiting for a yes."), delay: 15 };
  }
  if (/^(no|cancel)\b/i.test(text)) return { chunks: words("OK, I left it as it is."), delay: 15 };
  if (/\bslow\b/i.test(text)) return { chunks: words("This reply arrives slowly, one word at a time, so you can watch it stream in."), delay: 250 };
  return {
    chunks: words("This is Jade's test model. Try \"add <title> to <KEY>\" or \"delete <REF>\"; anything I change shows up here as a receipt you can undo."),
    delay: 20,
  };
}

/** The key the e2e (and a local demo) uses to see a rejected key: any key containing "reject". */
export const MOCK_REJECT_MARK = "reject";

export function devMockModel(): AiModelFactory {
  return (cfg) => {
    if (cfg.apiKey.includes(MOCK_REJECT_MARK)) {
      // As a provider answers a bad key: a 401 (its message is never shown; the API maps the status).
      const rejected = () => new APICallError({ message: "mock: key rejected", url: "mock://provider", requestBodyValues: {}, statusCode: 401, isRetryable: false });
      return new MockLanguageModelV4({
        provider: "jade-mock",
        modelId: "mock",
        doGenerate: async () => {
          throw rejected();
        },
        doStream: async () => {
          throw rejected();
        },
      });
    }
    return new MockLanguageModelV4({
      provider: "jade-mock",
      modelId: "mock",
      // Test connection (POST /v1/ai/test).
      doGenerate: async () => ({ content: [{ type: "text", text: "OK" }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] }),
      doStream: async ({ prompt }) => {
        const { chunks, delay } = script(prompt as unknown as PromptMessage[]);
        return { stream: simulateReadableStream({ chunks: chunks as never[], chunkDelayInMs: delay, initialDelayInMs: delay ? 150 : 0 }) };
      },
    });
  };
}
