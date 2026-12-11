import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { z } from "zod";
import { withLegacyEnv } from "../envCompat.js";
import { type FetchFunction, OPENROUTER_BASE_URL, type Resolver, guardedFetch } from "./baseUrl.js";

/**
 * Bring your own key: the owner picks one of these and pastes its API key. OpenRouter and Custom speak
 * the OpenAI Chat Completions API (@ai-sdk/openai-compatible); Custom adds the owner's own base URL.
 */
export const AiProvider = z.enum(["anthropic", "openai", "google", "openrouter", "custom"]);
export type AiProvider = z.infer<typeof AiProvider>;

export const PROVIDER_LABEL: Record<AiProvider, string> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", openrouter: "OpenRouter", custom: "custom provider" };

/** Only Custom stores a base URL; OpenRouter's is fixed (OPENROUTER_BASE_URL). */
export const takesBaseUrl = (p: AiProvider) => p === "custom";

/**
 * Suggested model ids. Anthropic defaults to the first; the others have no hard-coded default
 * (the owner types the model id).
 */
export const SUGGESTED_MODELS: Record<AiProvider, string[]> = {
  anthropic: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"],
  openai: [],
  google: [],
  openrouter: [],
  custom: [],
};

export interface AiModelConfig {
  provider: AiProvider;
  model: string;
  apiKey: string;
  /** Custom only: the checked base URL. */
  baseUrl?: string;
}

/** Makes the language model for a chat. Injected in tests (a mock model; no network). */
export type AiModelFactory = (cfg: AiModelConfig) => LanguageModel;

export interface ProviderModelOptions {
  /** Decides which base URLs and addresses are allowed (see baseUrl.ts). */
  nodeEnv: string;
  /** Tests only: replaces the network for OpenRouter and Custom (Custom still runs its checks first). */
  fetch?: FetchFunction;
  /** Tests only: DNS for Custom's request-time check. */
  resolve?: Resolver;
}

/**
 * The real factory. Anthropic's prompt-cache markers (chat.ts) live under providerOptions.anthropic, which
 * the OpenAI-compatible models ignore, so they reach Anthropic only.
 */
export function makeProviderModel(opts: ProviderModelOptions): AiModelFactory {
  return ({ provider, model, apiKey, baseUrl }) => {
    switch (provider) {
      case "anthropic":
        return createAnthropic({ apiKey })(model);
      case "openai":
        return createOpenAI({ apiKey })(model);
      case "google":
        return createGoogle({ apiKey })(model);
      case "openrouter":
        return createOpenAICompatible({ name: "openrouter", baseURL: OPENROUTER_BASE_URL, apiKey, includeUsage: true, fetch: opts.fetch })(model);
      case "custom":
        if (!baseUrl) throw new Error("the custom provider needs a base URL");
        return createOpenAICompatible({
          name: "custom",
          baseURL: baseUrl,
          apiKey,
          // No includeUsage: some self-hosted servers refuse stream_options, and Jade doesn't use the counts.
          fetch: guardedFetch({ nodeEnv: opts.nodeEnv, resolve: opts.resolve, transport: opts.fetch }),
        })(model);
    }
  };
}

/**
 * The e2e run's scripted model (devMock.ts) is used only with JADE_AI_MOCK=1 AND a NODE_ENV other than
 * production. In production the flag is ignored, whatever else is set.
 */
export function devMockEnabled(env: { NODE_ENV: string }, source: Record<string, string | undefined> = process.env): boolean {
  if (withLegacyEnv(source).JADE_AI_MOCK !== "1") return false;
  if (env.NODE_ENV === "production") {
    console.error("JADE_AI_MOCK is ignored in production");
    return false;
  }
  return true;
}
