/** The prefixes environment variables had under earlier names (Ruling 51); scripts/rebrand.mjs adds one on a rename. */
export const LEGACY_PREFIXES = ["STEWARD_"]; // rebrand:legacy=env

/**
 * The environment with the names from before the rename filled in: each old `STEWARD_X` that has no JADE_X becomes
 * JADE_X, so a server whose .env still has the old `STEWARD_MASTER_KEY` keeps starting. JADE_* wins when both are
 * set. Every reader of the process environment goes through this (parseEnv, the worker, the dev model switch).
 * Returns a copy.
 */
export function withLegacyEnv(source: Record<string, string | undefined>): Record<string, string | undefined> {
  const out = { ...source };
  // Newest legacy name first, so the most recent old value wins when several are set.
  for (const prefix of [...LEGACY_PREFIXES].reverse()) {
    for (const [name, value] of Object.entries(source)) {
      if (!name.startsWith(prefix)) continue;
      const current = `JADE_${name.slice(prefix.length)}`;
      if (out[current] === undefined) out[current] = value;
    }
  }
  return out;
}
