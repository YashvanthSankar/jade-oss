/**
 * The address people and agents reach this Jade at, from the request. Behind Caddy the Host header is the
 * public name and X-Forwarded-Proto says https; under `next dev` it is the dev server's own address.
 */
export function publicOrigin(req: Request): string {
  const first = (v: string | null) => v?.split(",")[0]?.trim() || null;
  const url = new URL(req.url);
  const host = first(req.headers.get("x-forwarded-host")) ?? first(req.headers.get("host")) ?? url.host;
  const proto = first(req.headers.get("x-forwarded-proto")) ?? url.protocol.replace(/:$/, "");
  const safeHost = /^[A-Za-z0-9.-]+(:\d+)?$/.test(host) ? host : url.host;
  return `${proto === "http" ? "http" : "https"}://${safeHost}`;
}
