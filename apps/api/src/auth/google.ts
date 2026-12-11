import { createHash, createPublicKey, type KeyObject, timingSafeEqual, verify as verifySig } from "node:crypto";
import { type FetchFunction, guardedFetch, type Resolver } from "../net/outbound.js";

/**
 * Sign in with Google (Task 26): OpenID Connect, authorization code flow with PKCE (S256), `state` and `nonce`.
 * The id_token is checked here: RS256 signature against Google's published keys (cached by their max-age), issuer,
 * audience = our client id, expiry, and the nonce we sent. Every request goes through the outbound guard, limited
 * to Google's two hosts over https.
 */

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const HOSTS = new Set(["oauth2.googleapis.com", "www.googleapis.com"]);
/** Clock skew allowed on exp and iat. */
const SKEW_S = 60;

/** Something about the Google answer was wrong. The message is safe to log: never a token or a claim value. */
export class GoogleError extends Error {
  override name = "GoogleError";
}

export interface GoogleClaims {
  sub: string;
  email: string;
  name?: string;
  givenName?: string;
}

const b64url = (b: Buffer) => b.toString("base64url");
/** The PKCE S256 challenge for a verifier. */
export const pkceChallenge = (verifier: string) => b64url(createHash("sha256").update(verifier).digest());

/** Equal strings, compared in constant time. */
function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function parseJson(part: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface GoogleOptions {
  clientId: string;
  clientSecret: string;
  /** `${WEB_ORIGIN}/api/v1/auth/google/callback` */
  redirectUri: string;
  nodeEnv: string;
  now: () => Date;
  resolve?: Resolver;
  transport?: FetchFunction;
}

export function createGoogle(o: GoogleOptions) {
  const send = guardedFetch({
    nodeEnv: o.nodeEnv,
    resolve: o.resolve,
    transport: o.transport,
    check: (url) => (url.protocol === "https:" && HOSTS.has(url.hostname) ? { ok: true } : { ok: false, message: "not a Google endpoint" }),
    privateMessage: "Google resolved to a blocked address",
  });
  let keys: Map<string, KeyObject> | null = null;
  let keysUntil = 0;
  let lastFetch = 0;

  async function loadKeys(): Promise<void> {
    const res = await send(GOOGLE_JWKS_URL, { signal: AbortSignal.timeout(10_000) }).catch((e: unknown) => {
      throw new GoogleError(`keys unreachable (${(e as Error).name})`);
    });
    if (!res.ok) throw new GoogleError(`keys answered ${res.status}`);
    const body = (await res.json().catch(() => null)) as { keys?: unknown } | null;
    const next = new Map<string, KeyObject>();
    for (const k of Array.isArray(body?.keys) ? body.keys : []) {
      const jwk = k as { kid?: unknown; kty?: unknown };
      if (typeof jwk.kid !== "string" || jwk.kty !== "RSA") continue;
      try {
        next.set(jwk.kid, createPublicKey({ key: k as never, format: "jwk" }));
      } catch {
        // a key we can't read is skipped
      }
    }
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 3600);
    keys = next;
    lastFetch = o.now().getTime();
    keysUntil = lastFetch + Math.min(Math.max(maxAge, 60), 24 * 3600) * 1000;
  }

  /** The key for `kid`: from the cache while it is fresh; an unknown kid refetches at most once a minute (rotation). */
  async function keyFor(kid: string): Promise<KeyObject | null> {
    const t = o.now().getTime();
    if (!keys || t >= keysUntil || (!keys.has(kid) && t - lastFetch >= 60_000)) await loadKeys();
    return keys?.get(kid) ?? null;
  }

  return {
    /** Where to send the browser. */
    authUrl(p: { state: string; nonce: string; verifier: string; loginHint?: string }): string {
      const q = new URLSearchParams({
        client_id: o.clientId,
        redirect_uri: o.redirectUri,
        response_type: "code",
        scope: "openid email profile",
        state: p.state,
        nonce: p.nonce,
        code_challenge: pkceChallenge(p.verifier),
        code_challenge_method: "S256",
        prompt: "select_account",
      });
      if (p.loginHint) q.set("login_hint", p.loginHint);
      return `${GOOGLE_AUTH_URL}?${q}`;
    },

    /** Trades the code (with the PKCE verifier) for an id_token and checks it. */
    async complete(code: string, verifier: string, nonce: string): Promise<GoogleClaims> {
      const res = await send(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          code,
          client_id: o.clientId,
          client_secret: o.clientSecret,
          redirect_uri: o.redirectUri,
          grant_type: "authorization_code",
          code_verifier: verifier,
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      }).catch((e: unknown) => {
        throw new GoogleError(`token endpoint unreachable (${(e as Error).name})`);
      });
      const body = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
      if (!res.ok || typeof body?.id_token !== "string") throw new GoogleError(`token endpoint answered ${res.status}`);
      return this.verifyIdToken(body.id_token, nonce);
    },

    /** Checks an id_token: signature, iss, aud, exp, iat, nonce, and a verified email. */
    async verifyIdToken(token: string, nonce: string): Promise<GoogleClaims> {
      const parts = token.split(".");
      if (parts.length !== 3) throw new GoogleError("id_token is not a JWT");
      const [h, p, s] = parts as [string, string, string];
      const header = parseJson(h);
      const claims = parseJson(p);
      if (!header || !claims) throw new GoogleError("id_token does not parse");
      if (header.alg !== "RS256" || typeof header.kid !== "string") throw new GoogleError("id_token has an unexpected algorithm");
      const key = await keyFor(header.kid);
      if (!key) throw new GoogleError("id_token key is unknown");
      if (!verifySig("RSA-SHA256", Buffer.from(`${h}.${p}`), key, Buffer.from(s, "base64url"))) throw new GoogleError("id_token signature is wrong");
      const now = o.now().getTime() / 1000;
      if (typeof claims.iss !== "string" || !ISSUERS.has(claims.iss)) throw new GoogleError("id_token issuer is wrong");
      const aud = claims.aud;
      const audOk = aud === o.clientId || (Array.isArray(aud) && aud.includes(o.clientId) && claims.azp === o.clientId);
      if (!audOk) throw new GoogleError("id_token audience is wrong");
      if (typeof claims.exp !== "number" || claims.exp + SKEW_S < now) throw new GoogleError("id_token has expired");
      if (typeof claims.iat === "number" && claims.iat - SKEW_S > now) throw new GoogleError("id_token is from the future");
      if (typeof claims.nonce !== "string" || !same(claims.nonce, nonce)) throw new GoogleError("id_token nonce is wrong");
      if (typeof claims.sub !== "string" || !claims.sub) throw new GoogleError("id_token has no subject");
      if (typeof claims.email !== "string" || !claims.email.includes("@")) throw new GoogleError("id_token has no email");
      if (claims.email_verified !== true && claims.email_verified !== "true") throw new GoogleError("email_not_verified");
      return {
        sub: claims.sub,
        email: claims.email.trim().toLowerCase(),
        name: typeof claims.name === "string" ? claims.name : undefined,
        givenName: typeof claims.given_name === "string" ? claims.given_name : undefined,
      };
    },
  };
}

export type Google = ReturnType<typeof createGoogle>;
