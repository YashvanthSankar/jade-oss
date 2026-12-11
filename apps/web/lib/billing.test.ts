import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { bannerFor, billingErrorText, type BillingView, money, peopleLine, perPeriod, planLine, priceWords } from "./billing";

const inr = (amountMinor: number) => ({ amountMinor, currency: "INR", period: "monthly", interval: 1 });
const base: BillingView = {
  hosted: true,
  configured: true,
  state: "free",
  plan: null,
  founderPrice: false,
  free: { limits: { projects: 3, keys: 2, people: 1, historyDays: 7 }, usage: { projects: 1, keys: 0, people: 1 }, limitsApply: true },
  overFreeLimits: false,
  over: { projects: false, keys: false, people: false },
  youAreReadOnly: false,
  subscriptionStatus: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  pastDueSince: null,
  graceEndsAt: null,
  downgradedAt: null,
  downgradeReason: null,
  seats: { billable: 1, viewers: 0 },
  seatsBilled: null,
  amount: null,
  seatSyncPending: false,
  seatSyncError: null,
  memberInvitesOpen: 0,
  prices: { pro: inr(99900), team: inr(79900), founderPro: inr(49900), founderTeam: inr(49900) },
  founder: { total: 10, left: 4, yours: false, held: false },
  canManage: true,
  paymentLink: null,
  canResume: false,
  notice: null,
  paidThrough: null,
  cancelEndsNow: null,
  period: null,
  freeWriterName: null,
  testCheckout: false,
  isTest: false,
  promo: null,
};

describe("billing words", () => {
  it("money is in rupees with Indian grouping", () => {
    expect(money(99900, "INR")).toBe("₹999");
    expect(money(239700, "INR")).toBe("₹2,397");
    expect(money(12345600, "INR")).toBe("₹1,23,456");
    expect(money(49950, "INR")).toBe("₹499.50");
    expect(perPeriod(inr(79900))).toBe("₹799/month");
    expect(priceWords(inr(79900), true)).toBe("₹799 a seat/month");
    expect(priceWords({ ...inr(99900), period: "monthly", interval: 3 }, false)).toBe("₹999/3 months");
    expect(peopleLine(1, 1)).toBe("1 of 1 person");
    expect(peopleLine(3, 1)).toBe("3 people (Free has 1)");
  });

  it("the plan line says where the workspace stands", () => {
    expect(planLine(base)).toBe("Free · 1 person · 3 projects · 2 agent keys");
    const team = { ...base, state: "active" as const, plan: "team" as const, seatsBilled: 3, amount: { minor: 239700, currency: "INR" }, currentPeriodEnd: "2027-02-04T10:00:00Z", period: { period: "monthly", interval: 1 } };
    expect(planLine(team)).toBe("Team · 3 seats · ₹2,397/month · renews 4 Feb");
    expect(planLine({ ...team, cancelAtPeriodEnd: true })).toBe("Team · 3 seats · ₹2,397/month · ends 4 Feb");
    expect(planLine({ ...team, plan: "pro", seatsBilled: 1, amount: { minor: 99900, currency: "INR" } })).toBe("Pro · ₹999/month · renews 4 Feb");
    expect(planLine({ ...base, state: "past_due", graceEndsAt: "2027-02-12T10:00:00Z" })).toBe("Payment failed: pay by 12 Feb to keep your plan");
    // The period is the plan's own: never "/month" for a plan that isn't monthly.
    expect(planLine({ ...team, period: { period: "yearly", interval: 1 } })).toBe("Team · 3 seats · ₹2,397/year · renews 4 Feb");
    expect(planLine({ ...team, period: null })).toBe("Team · 3 seats · ₹2,397 · renews 4 Feb");
    expect(planLine({ ...base, state: "exempt" })).toBe("Exempt: no plan needed on this server");
    // The server admin's ₹10 test (Task 32) gives Pro; its amount isn't one of the priced plans, so none is shown.
    expect(planLine({ ...team, plan: "pro", seatsBilled: 1, amount: null, isTest: true })).toBe("Pro · ₹10 test · renews 4 Feb");
    // Task 33: a discount code's one month.
    expect(planLine({ ...team, plan: "pro", seatsBilled: 1, amount: null, promo: { amount: { minor: 1000, currency: "INR" }, endsAt: "2027-02-09T10:00:00.000Z" } })).toBe("Pro · ₹10 code · ends 9 Feb");
    // Task 34: a code's ₹10 first month, then normal Pro; cancelled in that month, it ends then.
    const pro = { ...team, plan: "pro" as const, seatsBilled: 1, amount: { minor: 99900, currency: "INR" }, currentPeriodEnd: "2027-01-09T10:00:00.000Z" };
    const fm = { paid: { minor: 1000, currency: "INR" }, then: { minor: 99900, currency: "INR" }, from: "2027-01-09T10:00:00.000Z", cancelled: false };
    expect(planLine({ ...pro, firstMonth: fm })).toBe("Pro · ₹10 first month · then ₹999/month from 9 Jan");
    expect(planLine({ ...pro, cancelAtPeriodEnd: true, firstMonth: { ...fm, cancelled: true } })).toBe("Pro · ₹10 first month · ends 9 Jan");
    // Past start_at with no charge yet: pending, never a past "from" date, and not called a failed payment.
    const pending = { ...pro, state: "past_due" as const, graceEndsAt: "2027-01-16T10:00:00.000Z", firstMonth: { ...fm, pending: true } };
    expect(planLine(pending)).toBe("Pro · first ₹999 charge pending");
    expect(bannerFor(pending, "owner")).toEqual({ text: "Pro's first charge hasn't gone through yet. Pro stays until 16 Jan.", action: "Billing", href: "/settings/billing" });
  });

  it("the banner: owners only when a payment failed or over Free after a plan ended; others only when read-only", () => {
    expect(bannerFor(base, "owner")).toBeNull();
    expect(bannerFor({ ...base, state: "active", plan: "team" }, "owner")).toBeNull();
    expect(bannerFor({ ...base, state: "past_due", graceEndsAt: "2027-02-12T10:00:00Z", paymentLink: "https://rzp.io/i/x" }, "owner")).toEqual({ text: "Payment failed. Pay by 12 Feb to keep your plan.", action: "Pay now", href: "https://rzp.io/i/x" });
    expect(bannerFor({ ...base, state: "past_due" }, "member")).toBeNull();
    expect(bannerFor({ ...base, overFreeLimits: true, freeWriterName: "Nina" }, "owner")).toEqual({ text: "Free has one writer: you. Upgrade to let everyone edit.", action: "Upgrade", href: "/settings/billing" });
    expect(bannerFor({ ...base, overFreeLimits: true, youAreReadOnly: true, freeWriterName: "Nina" }, "member")).toEqual({ text: "Read-only: Free has one writer, Nina.", action: null, href: null });
    // A co-owner who isn't the billing owner is read-only too, and sees that line.
    expect(bannerFor({ ...base, overFreeLimits: true, youAreReadOnly: true, freeWriterName: "Nina" }, "owner")?.text).toBe("Read-only: Free has one writer, Nina.");
    expect(bannerFor({ ...base, state: "exempt", overFreeLimits: true }, "owner")).toBeNull();
    expect(bannerFor({ hosted: false }, "owner")).toBeNull();
  });

  it("a refused write in plain words", () => {
    expect(billingErrorText(new ApiError(402, "plan_limit", { body: { message: "Free includes 3 projects. Archive one or upgrade to Pro." } }))).toBe("Free includes 3 projects. Archive one or upgrade to Pro.");
    expect(billingErrorText(new ApiError(402, "payment_required"))).toBe("Read-only: this workspace is on Free, where only one person can make changes.");
    expect(billingErrorText(new ApiError(403, "forbidden"))).toBeNull();
  });
});
