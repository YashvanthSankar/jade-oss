import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Secrets at rest (AI provider keys): AES-256-GCM under JADE_MASTER_KEY, a fresh random 12-byte IV
 * per encryption, and the workspace id as AAD, so a row copied into another workspace won't decrypt.
 * Plaintext and the master key are never logged.
 */

export interface Sealed {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
}

/** The 32-byte key from its base64 form (env.ts has already checked the length). */
export function masterKeyFrom(base64: string): Buffer {
  const key = Buffer.from(base64, "base64");
  if (key.length !== 32) throw new Error("JADE_MASTER_KEY must be 32 bytes");
  return key;
}

export function encryptSecret(master: Buffer, workspaceId: string, plaintext: string): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", master, iv);
  cipher.setAAD(Buffer.from(workspaceId, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { ciphertext, iv, tag: cipher.getAuthTag() };
}

/** Throws if the master key, the workspace (AAD), the IV, the tag or the ciphertext is wrong. */
export function decryptSecret(master: Buffer, workspaceId: string, s: Sealed): string {
  const decipher = createDecipheriv("aes-256-gcm", master, Buffer.from(s.iv), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(workspaceId, "utf8"));
  decipher.setAuthTag(Buffer.from(s.tag));
  return Buffer.concat([decipher.update(Buffer.from(s.ciphertext)), decipher.final()]).toString("utf8");
}
