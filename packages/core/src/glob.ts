/** Path glob limits (Notebook), shared by memory paths (memory.ts) and the brief's matcher (brief.ts). */

/** A glob's limits (checked on write: memory paths, imports): length, wildcards, braces. */
export const GLOB_MAX_LENGTH = 200;
export const GLOB_MAX_WILDCARDS = 8;
/** At most this many alternatives after expanding `{a,b}` groups. */
export const GLOB_MAX_EXPANSIONS = 16;

/**
 * Why a glob is refused, or null when it is fine: at most 200 characters, at most 8 wildcards (`*` runs and `?`), and
 * braces without wildcards or nesting inside. The matcher is linear anyway; this keeps stored globs sane.
 */
export function globProblem(glob: string): string | null {
  if (glob.length > GLOB_MAX_LENGTH) return `longer than ${GLOB_MAX_LENGTH} characters`;
  const wild = (glob.match(/\*+|\?/g) ?? []).length;
  if (wild > GLOB_MAX_WILDCARDS) return `more than ${GLOB_MAX_WILDCARDS} wildcards`;
  let depth = 0;
  for (const c of glob) {
    if (c === "{") {
      if (depth) return "nested braces";
      depth = 1;
    } else if (c === "}") depth = 0;
    else if (depth && (c === "*" || c === "?")) return "a wildcard inside braces";
  }
  if (depth) return "an unclosed brace";
  return null;
}

