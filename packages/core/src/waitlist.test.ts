import { describe, expect, it } from "vitest";
import { checkWaitlist, WAITLIST_EMAIL_MAX, WAITLIST_NOTE_MAX } from "./waitlist.ts";

describe("checkWaitlist (Ruling 48)", () => {
  it("accepts an email, trimmed and lower-cased, with an optional note", () => {
    expect(checkWaitlist({ email: "  Sam@Example.COM " })).toEqual({ ok: true, value: { email: "sam@example.com", note: null } });
    expect(checkWaitlist({ email: "sam@example.com", note: "  Three repos, two agents.  " })).toEqual({
      ok: true,
      value: { email: "sam@example.com", note: "Three repos, two agents." },
    });
    expect(checkWaitlist({ email: "sam@example.com", note: "   " })).toEqual({ ok: true, value: { email: "sam@example.com", note: null } });
    expect(checkWaitlist({ email: "sam@example.com", note: null })).toMatchObject({ ok: true });
    expect(checkWaitlist({ email: "first.last+tag@sub.example.co.uk" })).toMatchObject({ ok: true });
  });

  it("refuses addresses that are not email addresses", () => {
    for (const email of ["", "sam", "sam@", "@example.com", "sam@example", "sam@example.c", "sam example@x.com", "sam@@example.com", "a..b@example.com", "<sam@example.com>", "sam@exa mple.com", "sam@exam\nple.com"]) {
      expect(checkWaitlist({ email }), email).toEqual({ ok: false, field: "email" });
    }
    expect(checkWaitlist({ email: `${"a".repeat(WAITLIST_EMAIL_MAX)}@example.com` })).toEqual({ ok: false, field: "email" });
    expect(checkWaitlist({ email: 42 })).toEqual({ ok: false, field: "email" });
    expect(checkWaitlist({})).toEqual({ ok: false, field: "email" });
  });

  it("refuses long or binary notes, unknown fields and non-objects", () => {
    expect(checkWaitlist({ email: "sam@example.com", note: "x".repeat(WAITLIST_NOTE_MAX + 1) })).toEqual({ ok: false, field: "note" });
    expect(checkWaitlist({ email: "sam@example.com", note: "x".repeat(WAITLIST_NOTE_MAX) })).toMatchObject({ ok: true });
    expect(checkWaitlist({ email: "sam@example.com", note: "bell\u0007" })).toEqual({ ok: false, field: "note" });
    expect(checkWaitlist({ email: "sam@example.com", note: "two\nlines" })).toMatchObject({ ok: true });
    expect(checkWaitlist({ email: "sam@example.com", note: 5 })).toEqual({ ok: false, field: "note" });
    expect(checkWaitlist({ email: "sam@example.com", role: "owner" })).toEqual({ ok: false, field: "body" });
    expect(checkWaitlist(null)).toEqual({ ok: false, field: "body" });
    expect(checkWaitlist("sam@example.com")).toEqual({ ok: false, field: "body" });
    expect(checkWaitlist([])).toEqual({ ok: false, field: "body" });
  });
});
