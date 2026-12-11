import type { Actor } from "@jade/core";
import type { ConfirmationStore } from "../ai/confirmations.js";
import type { AiModelFactory } from "../ai/providers.js";
import type { Db } from "../db/client.js";
import type { Env } from "../env.js";
import type { FetchFunction, Resolver } from "../net/outbound.js";
import type { RateLimiter } from "../net/rateLimit.js";
import type { LoopDetector } from "../ops/runActions.js";
import type { EmailSender } from "../email/sender.js";
import type { Billing } from "../billing/index.js";

/**
 * Who is signed in (Task 26): the session, and the user actor for the session's active workspace, or null when the
 * person belongs to no workspace right now (the session is still valid). Set by requireSession and requireUser.
 */
export interface SignedIn {
  userId: string;
  sessionId: string;
  actor: Extract<Actor, { type: "user" }> | null;
}

/** Hono generics shared by every route module. */
export type AppEnv = { Variables: { actor: Actor; who: SignedIn } };

/** What callers give createApp; createApp adds the shared limiters (and the email sender when none is given). */
export type AppInput = Omit<AppDeps, "agentLimiter" | "chatLimiter" | "confirmations" | "loops" | "signupLimiter" | "email" | "billing"> & {
  /** The email sender; undefined = from the environment (emailSenderFor). Null = not configured. */
  email?: EmailSender | null;
  /** Billing (Task 27); undefined = from the environment with the real Razorpay client. Tests inject a fake Razorpay. */
  billing?: Billing;
};

export interface AppDeps {
  db: Db;
  env: Env;
  now?: () => Date;
  /** Per-key request limiter for agents; createApp makes one and shares it. */
  agentLimiter: RateLimiter;
  /** Per-user chat limiter (20/min); createApp makes one. */
  chatLimiter: RateLimiter;
  /** Ask Jade agreements recorded by Confirm (per user, 10 minutes, used once); createApp makes one. */
  confirmations: ConfirmationStore;
  /** Each agent key's recent MCP calls, for loop detection (Task 25); createApp makes one. */
  loops: LoopDetector;
  /** Hosted mode: new workspaces per client address per day (sign-ups and "Create a workspace"); createApp makes one. */
  signupLimiter: RateLimiter;
  /** Sends sign-in codes and invites; null when email isn't configured (production with no RESEND_API_KEY). */
  email: EmailSender | null;
  /** Billing for hosted Jade (Task 27): the Razorpay configuration and client (null when billing isn't set up). */
  billing: Billing;
  /** Builds the chat model from the workspace's provider, model and key. Tests inject a mock. */
  aiModel?: AiModelFactory;
  /** DNS and transport for webhook URL checks and "Send test" (the outbound guard). Tests inject them. */
  outbound?: { resolve?: Resolver; transport?: FetchFunction };
}
