import type { Context } from "hono";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";
import { verifyPassword } from "./password.js";

/** Thrown by providers when sign-in fails; routes turn it into a 401. */
export class AuthError extends Error {}

/**
 * A way to prove who someone is. Stage 1 has the owner password; an OIDC provider
 * plugs in later: `begin` redirects to the issuer, `complete` handles the callback.
 * Either way `complete` yields a userId and the session layer takes over.
 */
export interface AuthProvider {
  id: string;
  begin(c: Context): Promise<Response>;
  complete(c: Context): Promise<{ userId: string }>;
}

export function createPasswordProvider(db: Db): AuthProvider {
  return {
    id: "password",
    // no redirect step for a password
    begin: async (c) => c.json({ error: "not_supported" }, 405),
    async complete(c) {
      const body = (await c.req.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
      const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body?.password === "string" ? body.password : "";
      if (password.length > 1024) throw new AuthError("password too long");
      const [user] = email ? await db.select().from(users).where(eq(users.email, email)) : [];
      const ok = await verifyPassword(user?.passwordHash, password);
      if (!user || !ok) throw new AuthError("invalid credentials");
      return { userId: user.id };
    },
  };
}
