import { ApiError } from "./api";

/** Plain-English messages for the sign-in and sign-up flows (Task 26). */
export function signInErrorText(e: unknown, mode: "signin" | "signup" | "invite" = "signin"): string {
  if (e instanceof ApiError) {
    if (e.code === "network") return "Jade's server isn't answering. Check your connection, then try again.";
    if (e.code === "email_not_configured") return "This server can't send email yet. Ask the person who runs it to set up email, or sign in with a password.";
    if (e.code === "email_failed") return "The email didn't go out. Try again in a moment.";
    if (e.code === "invalid_code") {
      const left = (e.body as { triesLeft?: number } | null)?.triesLeft;
      return left === 1 ? "That code isn't right. 1 try left." : left ? `That code isn't right. ${left} tries left.` : "That code isn't right.";
    }
    if (e.code === "code_expired") return "That code has expired or was used up. Send a new one.";
    if (e.code === "no_code_here") return "This code has expired or was sent from another browser. Send a new code from this page.";
    if (e.code === "too_many_failed_codes") return "Too many wrong codes for this email today. Try again tomorrow, or continue with Google.";
    if (e.code === "no_account") return "There's no account for that email here. Ask the workspace owner to invite you.";
    if (e.code === "signup_limit") return "Too many new workspaces from this network today. Try again tomorrow.";
    if (e.code === "setup_needed") return "This server isn't set up yet. Try again later.";
    if (e.code === "invite_invalid") return "That invite was just used or withdrawn. Ask for a new one.";
    if (e.status === 429) return e.retryAfter ? `Too many codes. Try again in ${e.retryAfter} s.` : "Too many tries. Wait a minute, then try again.";
    if (e.status === 400) return mode === "invite" ? "Something about that request was off. Reload the page." : "Enter an email address like you@example.com.";
  }
  return "Something went wrong on the server. Try again.";
}

/** What /signin?error=… (Google's way back) means. */
export function googleErrorText(code: string | null): string | null {
  switch (code) {
    case null:
    case "":
      return null;
    case "google_cancelled":
      return "Google sign-in was cancelled.";
    case "google_unverified":
      return "Google hasn't verified that email address, so Jade can't use it. Use an email code instead.";
    case "google_unavailable":
      return "Google sign-in isn't set up on this server.";
    case "no_account":
      return "There's no account for that Google email here. Ask the workspace owner to invite you.";
    case "signup_limit":
      return "Too many new workspaces from this network today. Try again tomorrow.";
    case "setup_needed":
      return "This server isn't set up yet. Try again later.";
    case "wrong_email":
      return "That Google account has a different email than the invite.";
    default:
      return "Google sign-in didn't work. Try again, or use an email code.";
  }
}

/** A plausible email address (the server checks properly). */
export const looksLikeEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
