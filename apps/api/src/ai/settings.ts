import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { aiSettings } from "../db/schema.js";
import type { Env } from "../env.js";
import { decryptSecret, encryptSecret, masterKeyFrom } from "./crypto.js";
import { type AiModelConfig, AiProvider, takesBaseUrl } from "./providers.js";

type Row = typeof aiSettings.$inferSelect;

export async function loadAiRow(db: Db, workspaceId: string): Promise<Row | null> {
  const [row] = await db.select().from(aiSettings).where(eq(aiSettings.workspaceId, workspaceId));
  return row ?? null;
}

/** The plaintext key, or null if it can't be decrypted (e.g. the master key changed). Never logs it. */
export function openKey(env: Env, row: Row): string | null {
  try {
    return decryptSecret(masterKeyFrom(env.JADE_MASTER_KEY), row.workspaceId, {
      ciphertext: row.keyCiphertext,
      iv: row.keyIv,
      tag: row.keyTag,
    });
  } catch {
    console.error(`ai key decrypt failed workspace=${row.workspaceId}`);
    return null;
  }
}

/** Provider, model, decrypted key (and Custom's base URL) for a chat; null when no usable key is set. */
export async function loadAiConfig(db: Db, env: Env, workspaceId: string): Promise<AiModelConfig | null> {
  const row = await loadAiRow(db, workspaceId);
  return row ? configOf(env, row) : null;
}

export function configOf(env: Env, row: Row): AiModelConfig | null {
  const provider = AiProvider.safeParse(row.provider);
  const apiKey = openKey(env, row);
  if (!provider.success || apiKey === null) return null;
  if (takesBaseUrl(provider.data) && !row.baseUrl) return null;
  const cfg: AiModelConfig = { provider: provider.data, model: row.model, apiKey };
  if (takesBaseUrl(provider.data) && row.baseUrl) cfg.baseUrl = row.baseUrl;
  return cfg;
}

/** Encrypts and stores (insert or replace) the workspace's key, with provider, model and base URL (Custom only). */
export async function saveAiKey(db: Db, env: Env, input: Omit<AiModelConfig, "baseUrl"> & { baseUrl?: string | null; workspaceId: string; userId: string }): Promise<void> {
  const sealed = encryptSecret(masterKeyFrom(env.JADE_MASTER_KEY), input.workspaceId, input.apiKey);
  const values = {
    provider: input.provider,
    model: input.model,
    baseUrl: input.baseUrl ?? null,
    keyCiphertext: sealed.ciphertext,
    keyIv: sealed.iv,
    keyTag: sealed.tag,
    updatedBy: input.userId,
    updatedAt: new Date(),
  };
  await db
    .insert(aiSettings)
    .values({ workspaceId: input.workspaceId, ...values })
    .onConflictDoUpdate({ target: aiSettings.workspaceId, set: values });
}
