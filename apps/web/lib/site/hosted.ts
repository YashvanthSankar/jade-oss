/**
 * Is this the hosted service (Task 26)? Read on the server from JADE_HOSTED (the old STEWARD_HOSTED name too), the
 * same switch the API uses. The landing page is built with it: "Start free" and "Sign in" instead of Request access.
 */
export function siteHosted(env: Record<string, string | undefined> = process.env): boolean {
  const v = env.JADE_HOSTED ?? env.STEWARD_HOSTED ?? ""; // rebrand:keep
  return /^(1|true|yes|on)$/i.test(v.trim());
}
