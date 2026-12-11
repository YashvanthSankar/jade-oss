import { hash, verify } from "@node-rs/argon2";

// Algorithm.Argon2id === 2 (const enum in the package; use the literal under isolatedModules)
const opts = { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string): Promise<string> => hash(password, opts);

let dummy: Promise<string> | undefined;
/** Verifies; when there is no stored hash, still does the same work against a dummy hash. */
export async function verifyPassword(stored: string | null | undefined, password: string): Promise<boolean> {
  const target = stored ?? (await (dummy ??= hashPassword(crypto.randomUUID())));
  try {
    const ok = await verify(target, password);
    return stored ? ok : false;
  } catch {
    return false;
  }
}
