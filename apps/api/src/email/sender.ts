import type { Env } from "../env.js";
import { type FetchFunction, guardedFetch, type Resolver } from "../net/outbound.js";

/** One email: plain text plus a simple HTML version of the same words. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * Sends Jade's emails (Task 26): sign-in codes, invites, and the "no account here" note. `resend` posts to Resend's
 * API; `dev` keeps them in memory (and prints them) for local runs and tests. A sender never logs a code or a token
 * in production: the Resend sender logs nothing about the message at all.
 */
export interface EmailSender {
  readonly kind: "resend" | "dev";
  /** Resolves once the provider accepted the message; rejects with EmailError otherwise. */
  send(message: EmailMessage): Promise<void>;
}

/** The provider refused or couldn't be reached. Its message is safe to log (a status code or an error class, never content). */
export class EmailError extends Error {
  override name = "EmailError";
}

export const RESEND_URL = "https://api.resend.com/emails";
const RESEND_HOST = "api.resend.com";

/** A subject or address with a line break could add mail headers downstream: never send one. */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

/**
 * Resend's HTTP API. The request goes through the outbound guard (DNS checked, redirects refused), limited to
 * api.resend.com over https, and gives up after 10 s.
 */
export function createResendSender(o: { apiKey: string; from: string; nodeEnv: string; resolve?: Resolver; transport?: FetchFunction }): EmailSender {
  const send = guardedFetch({
    nodeEnv: o.nodeEnv,
    resolve: o.resolve,
    transport: o.transport,
    check: (url) => (url.protocol === "https:" && url.hostname === RESEND_HOST ? { ok: true } : { ok: false, message: "not the email provider" }),
    privateMessage: "the email provider resolved to a blocked address",
  });
  return {
    kind: "resend",
    async send(m) {
      let res: Response;
      try {
        res = await send(RESEND_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${o.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ from: oneLine(o.from), to: [oneLine(m.to)], subject: oneLine(m.subject), text: m.text, html: m.html }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (err) {
        throw new EmailError(`email provider unreachable (${(err as Error).name})`);
      }
      // Drain the body without keeping or logging it.
      await res.arrayBuffer().catch(() => undefined);
      if (!res.ok) throw new EmailError(`email provider answered ${res.status}`);
    },
  };
}

export interface DevSender extends EmailSender {
  readonly kind: "dev";
  /** Every message sent, oldest first (the last 200). Tests and the e2e run read it. */
  readonly outbox: (EmailMessage & { at: string })[];
}

/** Local runs and tests only (never production): keeps the message in memory and prints it. */
export function createDevSender(opts: { log?: ((line: string) => void) | null } = {}): DevSender {
  const outbox: (EmailMessage & { at: string })[] = [];
  const log = opts.log === undefined ? (line: string) => console.log(line) : opts.log;
  return {
    kind: "dev",
    outbox,
    async send(m) {
      outbox.push({ ...m, at: new Date().toISOString() });
      if (outbox.length > 200) outbox.splice(0, outbox.length - 200);
      log?.(`email (dev outbox) to=${m.to} subject="${oneLine(m.subject)}"\n${m.text}`);
    },
  };
}

/**
 * The sender this server uses: Resend when RESEND_API_KEY is set; otherwise the dev outbox outside production; in
 * production with no key, null (email features answer 503 email_not_configured).
 */
export function emailSenderFor(env: Pick<Env, "RESEND_API_KEY" | "EMAIL_FROM" | "NODE_ENV">, outbound?: { resolve?: Resolver; transport?: FetchFunction }): EmailSender | null {
  if (env.RESEND_API_KEY && env.EMAIL_FROM) {
    return createResendSender({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, nodeEnv: env.NODE_ENV, resolve: outbound?.resolve, transport: outbound?.transport });
  }
  return env.NODE_ENV === "production" ? null : createDevSender();
}
