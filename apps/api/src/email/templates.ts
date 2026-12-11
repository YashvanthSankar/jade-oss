import type { EmailMessage } from "./sender.js";

/** Plain, short emails (Task 26): text plus simple HTML, no images, no tracking. */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(paragraphs: string[], button?: { label: string; url: string }): string {
  const p = (t: string) => `<p style="margin:0 0 16px;font:15px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1c1b19">${t}</p>`;
  const b = button
    ? `<p style="margin:24px 0"><a href="${esc(button.url)}" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#1c1b19;color:#ffffff;text-decoration:none;font:500 14px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">${esc(button.label)}</a></p>`
    : "";
  return `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f5f4f1"><div style="max-width:480px;margin:0 auto">${paragraphs.map(p).join("")}${b}</div></body></html>`;
}

/** "123456" → "123 456". */
export const spacedCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

export function codeEmail(to: string, code: string): EmailMessage {
  const c = spacedCode(code);
  const text = `Your Jade sign-in code: ${c}. It works for 10 minutes. If you didn't ask for it, ignore this email.`;
  return {
    to,
    subject: `Your Jade sign-in code: ${c}`,
    text: `${text}\n`,
    html: page([
      `Your Jade sign-in code:`,
      `<strong style="font:600 28px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em">${esc(c)}</strong>`,
      `It works for 10 minutes. If you didn't ask for it, ignore this email.`,
    ]),
  };
}

/** Self-hosted servers only: someone asked for a code for an address with no account here. */
export function noAccountEmail(to: string, origin: string): EmailMessage {
  const host = new URL(origin).host;
  const text = `Someone asked to sign in to Jade at ${host} with this address, but there is no account for it there. If it was you, ask the person who runs that Jade to invite you. If it wasn't, ignore this email.`;
  return { to, subject: "Signing in to Jade", text: `${text}\n`, html: page([esc(text)]) };
}

/** The longest inviter or workspace name an invite email shows. */
export const INVITE_NAME_MAX = 60;

/** A user-written name for an email: one line, no control, zero-width or bidi characters, at most 60 characters. */
export function plainName(s: string, max = INVITE_NAME_MAX): string {
  const one = s
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    // Zero-width and bidi controls: they could hide or reorder text on the labelled line.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

/**
 * The invite (Task 26 fix). The subject is fixed: names people choose never go in it. In the body the inviter and
 * the workspace are on their own labelled lines, shortened, so they can't read as Jade's own words.
 */
export function inviteEmail(o: { to: string; inviter: string; workspace: string; url: string; expiresAt: Date }): EmailMessage {
  const when = o.expiresAt.toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const inviter = plainName(o.inviter) || "Someone";
  const workspace = plainName(o.workspace) || "A workspace";
  const expiry = `The link works until ${when} and can be used once. If you weren't expecting it, ignore this email.`;
  const label = (k: string, v: string) =>
    `<span style="color:#6b6a66">${esc(k)}:</span> <span style="font-weight:500">${esc(v)}</span>`;
  return {
    to: o.to,
    subject: "You're invited to a workspace on Jade",
    text: `You're invited to a workspace on Jade.\n\nInvited by: ${inviter}\nWorkspace: ${workspace}\n\nJoin here: ${o.url}\n\n${expiry}\n`,
    html: page([`You're invited to a workspace on Jade.`, `${label("Invited by", inviter)}<br>${label("Workspace", workspace)}`, esc(expiry)], { label: "Join the workspace", url: o.url }),
  };
}
