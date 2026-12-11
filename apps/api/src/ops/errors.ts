export type OpsErrorCode = "forbidden" | "not_found" | "conflict" | "validation" | "already_undone" | "payment_required";

/** A typed failure from the ops engine. Routes map codes to 403/404/409/400/409 (and payment_required to 402). */
export class OpsError extends Error {
  override readonly name = "OpsError";
  constructor(
    readonly code: OpsErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new OpsError("not_found", `${what} not found`);
/** A conflict with a machine-readable code (in_trash, archived, key_taken, ...) that routes pass through. */
export const conflict = (code: string, message = code) => new OpsError("conflict", message, { code });
export const forbidden = (message = "not allowed") => new OpsError("forbidden", message);

/** Postgres SQLSTATE of a driver error, unwrapping drizzle's DrizzleQueryError. */
export function pgCode(err: unknown): string | undefined {
  for (let e: unknown = err, i = 0; e && i < 3; e = (e as { cause?: unknown }).cause, i++) {
    const c = (e as { code?: unknown }).code;
    if (typeof c === "string" && /^[0-9A-Z]{5}$/.test(c)) return c;
  }
  return undefined;
}

/** Turns constraint violations into typed errors; anything else is rethrown as is. */
export function mapDbError(err: unknown): unknown {
  if (err instanceof OpsError) return err;
  const c = pgCode(err);
  if (c === "23505") return conflict("duplicate", "already exists");
  if (c === "23503" || c === "23514" || c === "22P02" || c === "22007" || c === "22008") {
    return new OpsError("validation", "invalid value");
  }
  return err;
}

/** The issue message a refused secret carries (REST adds `reason`, MCP explains it). */
export const SECRET_REASON = "looks_like_secret";

/** Text that looks like a key or token (Task 24): memory, notes and checkpoints never store one. */
export const secretRejected = (field: string, kind: string) =>
  new OpsError("validation", `the ${field} looks like a ${kind}`, [{ path: [field], message: SECRET_REASON }]);

/** True when a validation error is the secret guard's. */
export const isSecretRejection = (err: OpsError) =>
  err.code === "validation" && Array.isArray(err.details) && err.details.some((i) => (i as { message?: unknown }).message === SECRET_REASON);
