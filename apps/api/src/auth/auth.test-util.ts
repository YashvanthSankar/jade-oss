import { createDb } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { type AppInput, createApp } from "../app.js";
import { parseEnv } from "../env.js";
import { createDevSender, type EmailSender } from "../email/sender.js";
import { billingFor } from "../billing/index.js";
import type { RazorpayApi } from "../billing/razorpay.js";

/** The Razorpay values a billing test server runs with (fake; the fake Razorpay knows these plan ids). */
export const RAZORPAY_ENV = {
  RAZORPAY_KEY_ID: "rzp_test_fakekey01",
  RAZORPAY_KEY_SECRET: "testkeysecret0123456789",
  RAZORPAY_WEBHOOK_SECRET: "testwebhooksecret0123",
  RAZORPAY_PLAN_SOLO: "plan_solo01",
  RAZORPAY_PLAN_TEAM: "plan_team01",
  RAZORPAY_PLAN_FOUNDER_SOLO: "plan_fsolo01",
  RAZORPAY_PLAN_FOUNDER_TEAM: "plan_fteam01",
};

export const ORIGIN = "https://jade.example.com";
export const PEPPER = "test-pepper-0123456789-abcdefghijklmnop";
export const PW = "correct horse battery";
/** A test-only master key: base64 of 32 bytes. */
export const MASTER_KEY = Buffer.alloc(32, 7).toString("base64");

export function peer(addr: string) {
  return { incoming: { socket: { remoteAddress: addr } } };
}

export async function makeApp(
  opts: {
    url?: string;
    origin?: string;
    nodeEnv?: string;
    aiModel?: AppInput["aiModel"];
    setupToken?: string;
    outbound?: AppInput["outbound"];
    /** Task 26: hosted mode (public sign-up). */
    hosted?: boolean;
    /** The email sender; default: a quiet dev sender whose outbox the test reads (`outbox`). Null = not configured. */
    email?: EmailSender | null;
    /** Google sign-in client values (tests mock Google through `outbound`). */
    google?: { clientId: string; clientSecret: string };
    /** Serve GET /v1/dev/outbox. */
    devOutbox?: boolean;
    /** Task 27: a fake Razorpay; billing is configured (RAZORPAY_ENV) when given. */
    razorpay?: RazorpayApi;
    /** Task 27: the Razorpay values without a client (billing configured but nothing to call). */
    billingEnv?: boolean;
    /** More environment values (e.g. Task 32's RAZORPAY_PLAN_TEST). */
    env?: Record<string, string>;
  } = {},
) {
  const h = await createDb(opts.url ?? { pglite: true });
  await migrate(h);
  const clock = { t: new Date("2026-12-08T12:00:00Z") };
  const env = parseEnv({
    DATABASE_URL: "postgres://unused",
    WEB_ORIGIN: opts.origin ?? ORIGIN,
    NODE_ENV: opts.nodeEnv ?? "test",
    AGENT_KEY_PEPPER: PEPPER,
    JADE_MASTER_KEY: MASTER_KEY,
    SETUP_TOKEN: opts.setupToken,
    JADE_HOSTED: opts.hosted ? "true" : undefined,
    GOOGLE_CLIENT_ID: opts.google?.clientId,
    GOOGLE_CLIENT_SECRET: opts.google?.clientSecret,
    JADE_DEV_OUTBOX: opts.devOutbox ? "1" : undefined,
    ...(opts.razorpay || opts.billingEnv ? RAZORPAY_ENV : {}),
    ...opts.env,
  });
  const dev = createDevSender({ log: null });
  const email = opts.email === undefined ? dev : opts.email;
  const billing = billingFor(env, opts.razorpay ?? null);
  const app = createApp({ db: h.db, env, now: () => clock.t, aiModel: opts.aiModel, outbound: opts.outbound, email, billing });
  /**
   * The sign-in code cookie (jade_code, Task 26 fix 2) each "browser" holds. Tests model one browser per client
   * address unless they pass `browser`: the cookie from /email/start is kept and sent with /email/verify.
   */
  const codeJar = new Map<string, string>();
  const req = async (
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string>; cookie?: string; ip?: string; origin?: string | null; browser?: string } = {},
  ) => {
    const headers: Record<string, string> = { ...init.headers };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.origin !== null) headers.origin = init.origin ?? env.WEB_ORIGIN;
    const ip = init.ip ?? "203.0.113.9";
    const browser = init.browser ?? ip;
    const jar = path.startsWith("/v1/auth/email/") && !/jade_code=/.test(init.cookie ?? "") ? codeJar.get(browser) : undefined;
    const cookie = [init.cookie, jar].filter(Boolean).join("; ");
    if (cookie) headers.cookie = cookie;
    const res = await app.request(
      path,
      { method: init.method ?? (init.body !== undefined ? "POST" : "GET"), headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined },
      peer(ip),
    );
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const m = /^((?:__Host-)?jade_code)=([^;]*)/.exec(sc);
      if (m) {
        if (m[2]) codeJar.set(browser, `${m[1]}=${m[2]}`);
        else codeJar.delete(browser);
      }
    }
    return res;
  };
  const setup = (over: Record<string, unknown> = {}) =>
    req("/v1/setup", { body: { name: "Robin", email: "robin@example.com", password: PW, ...over } });
  /** The latest sign-in code the dev outbox holds for `to` (from "123 456" in the text). */
  const lastCode = (to: string): string => {
    const m = [...dev.outbox].reverse().find((x) => x.to === to && /sign-in code/.test(x.subject));
    const code = /(\d{3}) (\d{3})/.exec(m?.text ?? "");
    if (!code) throw new Error(`no sign-in code for ${to}`);
    return `${code[1]}${code[2]}`;
  };
  /** The latest invite link's token the dev outbox holds for `to`. */
  const lastInvite = (to: string): string => {
    const m = [...dev.outbox].reverse().find((x) => x.to === to && /invited to a workspace/.test(x.subject));
    const t = /\/invite\/([A-Za-z0-9_-]{43})/.exec(m?.text ?? "");
    if (!t) throw new Error(`no invite for ${to}`);
    return t[1]!;
  };
  /** Email code sign-in (or hosted sign-up) for `email`; returns the verify response. */
  const codeSignIn = async (email: string, o: { ip?: string; invite?: string; cookie?: string; browser?: string } = {}) => {
    const start = await req("/v1/auth/email/start", { body: { email, invite: o.invite }, ip: o.ip, browser: o.browser });
    if (start.status !== 204) throw new Error(`email/start ${start.status} ${await start.text()}`);
    return req("/v1/auth/email/verify", { body: { email, code: lastCode(email), invite: o.invite }, ip: o.ip, cookie: o.cookie, browser: o.browser });
  };
  /** The code cookie a browser holds now ("name=value"), if any. */
  const codeCookieOf = (browser: string) => codeJar.get(browser);
  return { h, app, req, setup, clock, env, billing, outbox: dev.outbox, lastCode, lastInvite, codeSignIn, codeCookieOf };
}

/** The session cookie ("jade_session=…") a response set. */
export function cookieOf(res: Response): string {
  const all = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie") ?? ""];
  const session = all.find((c) => c.startsWith("jade_session="));
  return (session ?? all[0] ?? "").split(";")[0]!;
}
