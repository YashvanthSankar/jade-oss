"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/api";
import {
  billingStore,
  type BillingView,
  cancelPlan,
  checkCode,
  type CodeCheck,
  dismissNotice,
  type CheckoutStart,
  type Invoice,
  listInvoices,
  money,
  periodWord,
  PLAN_NAME,
  planLine,
  priceWords,
  refreshBilling,
  resumePlan,
  shortDay,
  startCheckout,
  switchPlan,
  useBilling,
  peopleLine,
  usageLine,
  verifyCheckout,
} from "@/lib/billing";
import p from "@/components/pages.module.css";
import m from "@/components/members.module.css";
import b from "@/components/billing.module.css";

/**
 * Settings → Billing (Task 27, hosted Jade). Everyone sees the plan in plain words and what Free uses; owners choose
 * Pro or Team (Razorpay Checkout opens on the page; checkout.js is loaded here only), switch, cancel, resume a paused
 * plan, pay a failed charge, and see invoices. Every amount is the Razorpay plan's own, in rupees.
 */

const CHECKOUT_JS = "https://checkout.razorpay.com/v1/checkout.js";

interface RazorpayResponse {
  razorpay_payment_id: string;
  razorpay_subscription_id: string;
  razorpay_signature: string;
}
type RazorpayCtor = new (o: Record<string, unknown>) => { open(): void };
declare global {
  interface Window {
    Razorpay?: RazorpayCtor;
  }
}

/** Razorpay's checkout.js, added to this page once. False when it can't load (blocked, offline). */
function loadCheckout(): Promise<boolean> {
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${CHECKOUT_JS}"]`);
    const s = existing ?? document.createElement("script");
    s.addEventListener("load", () => resolve(!!window.Razorpay), { once: true });
    s.addEventListener("error", () => resolve(false), { once: true });
    if (!existing) {
      s.src = CHECKOUT_JS;
      s.async = true;
      document.head.appendChild(s);
    }
    setTimeout(() => resolve(!!window.Razorpay), 15_000);
  });
}

function errorWords(e: unknown): string {
  if (e instanceof ApiError) {
    const body = e.body as { message?: unknown; code?: unknown } | null;
    if (typeof body?.message === "string") return body.message;
    if (e.status === 0) return "Couldn't reach Jade. Try again.";
    if (e.status === 403) return "Only owners can change the plan.";
  }
  return "Something went wrong. Nothing was charged. Try again.";
}

export function BillingPage() {
  const billing = useBilling();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  // A discount code (Task 33): typed, checked by the server, then sent with Choose Pro.
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeText, setCodeText] = useState("");
  const [code, setCode] = useState<CodeCheck | null>(null);

  useEffect(() => {
    void refreshBilling();
  }, []);
  const v = billing && billing.hosted ? billing : null;
  const live = !!v && (v.state === "active" || v.state === "past_due");
  useEffect(() => {
    if (!v?.canManage || !live) return;
    listInvoices()
      .then((r) => setInvoices(r.invoices))
      .catch(() => setInvoices(null));
  }, [v?.canManage, live, v?.currentPeriodEnd]);

  const apply = (next: BillingView) => billingStore.getState().set(next);

  /** After Checkout: the server checks the signature and asks Razorpay; a webhook may land a moment later. */
  const confirmPaid = useCallback(async (r: RazorpayResponse, plan: "pro" | "team") => {
    setBusy("verify");
    try {
      let next = await verifyCheckout(r);
      for (let i = 0; i < 5 && next.state === "free"; i++) {
        await new Promise((res) => setTimeout(res, 1500));
        const b2 = await refreshBilling();
        if (b2 && b2.hosted) next = b2;
      }
      apply(next);
      setNote(next.state === "free" ? "Razorpay has your payment. Your plan shows here in a moment." : `Payment received. You're on ${PLAN_NAME[plan]}.`);
    } catch (e) {
      setError(errorWords(e));
    } finally {
      setBusy(null);
    }
  }, []);

  const choose = async (choice: "pro" | "team" | "test") => {
    // The server admin's ₹10 test (Task 32) is a Pro checkout on the test plan.
    const plan = choice === "test" ? "pro" : choice;
    setBusy(choice);
    setError(null);
    setNote(null);
    setFallback(null);
    let start: CheckoutStart;
    try {
      start = await startCheckout(choice, choice === "pro" && code?.ok ? code.code : undefined);
    } catch (e) {
      setError(errorWords(e));
      setBusy(null);
      return;
    }
    const ok = await loadCheckout();
    if (!ok || !window.Razorpay) {
      setFallback(start.shortUrl);
      setError("Razorpay's checkout didn't open on this page.");
      setBusy(null);
      return;
    }
    const rzp = new window.Razorpay({
      key: start.keyId,
      subscription_id: start.subscriptionId,
      name: "Jade",
      description: choice === "test" ? `Test payment for ${start.name}` : `${PLAN_NAME[plan]} for ${start.name}`,
      prefill: start.prefill,
      theme: { color: "#141414" },
      handler: (r: RazorpayResponse) => void confirmPaid(r, plan),
      modal: { ondismiss: () => setBusy(null) },
    });
    rzp.open();
  };

  const applyCode = async () => {
    setBusy("code");
    setError(null);
    try {
      setCode(await checkCode(codeText.trim()));
    } catch (e) {
      setError(e instanceof ApiError && e.status === 429 ? "Too many code attempts. Try again later." : errorWords(e));
    } finally {
      setBusy(null);
    }
  };

  const act = async (key: string, fn: () => Promise<BillingView>, done: string | ((next: BillingView) => string)) => {
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      const next = await fn();
      apply(next);
      setNote(typeof done === "string" ? done : done(next));
    } catch (e) {
      setError(errorWords(e));
    } finally {
      setBusy(null);
      setConfirmCancel(false);
    }
  };

  if (!billing) return <p className={p.help} style={{ marginTop: 24 }}>Loading billing…</p>;
  if (!v) {
    return (
      <section className={p.section}>
        <p className={b.lead}>This server is self-hosted. There is nothing to pay.</p>
      </section>
    );
  }
  if (!v.configured) {
    return (
      <section className={p.section} aria-labelledby="plan-h">
        <h2 className={p.group} id="plan-h">
          Plan
        </h2>
        <div className={p.row}>
          <div>
            <div className={p.label}>Billing</div>
            <div className={p.desc}>Billing isn&apos;t set up on this server yet. Everything works as it is; nothing is limited.</div>
          </div>
          <div className={p.ctrl}>
            <div className={p.value} data-testid="plan-line">
              Billing isn&apos;t set up on this server yet
            </div>
          </div>
        </div>
      </section>
    );
  }

  const prices = v.prices;
  const founderOn = v.founder.yours || v.founder.left > 0;
  const proPrice = prices ? (founderOn ? prices.founderPro : prices.pro) : null;
  const teamPrice = prices ? (founderOn ? prices.founderTeam : prices.team) : null;
  const teamSeats = Math.max(2, v.seats.billable);
  const owner = v.canManage;
  // The server admin's ₹10 test payment (Task 32): only they see it, also on their own exempt workspace.
  const testLine = v.testCheckout ? (
    <p className={p.help} style={{ marginTop: 10 }} data-testid="test-checkout">
      Test payment: ₹10 (only you see this){" "}
      <button className={p.textbtn} type="button" disabled={busy !== null} onClick={() => void choose("test")}>
        {busy === "test" ? "Opening Razorpay…" : "Pay ₹10"}
      </button>
    </p>
  ) : null;

  return (
    <>
      <section className={p.section} aria-labelledby="plan-h">
        <h2 className={p.group} id="plan-h">
          Plan
        </h2>
        <div className={p.row}>
          <div>
            <div className={p.label}>Your plan</div>
            <div className={p.desc}>{owner ? "Only owners change the plan." : "Only owners change the plan. Ask one of them."}</div>
          </div>
          <div className={p.ctrl}>
            <div className={b.line} data-testid="plan-line">
              {planLine(v)}
            </div>
            {v.founder.yours && live && !v.firstMonth && <div className={p.help}>Founder price, for life.</div>}
            {v.firstMonth && !v.firstMonth.cancelled && !v.firstMonth.pending && v.firstMonth.from && owner && (
              <div className={p.help} data-testid="first-month">
                Cancel before {shortDay(v.firstMonth.from)} to pay nothing more.
              </div>
            )}
            {v.founder.held && <div className={p.help}>Founder price held for this checkout until its first charge.</div>}
            {v.notice && owner && (
              <div className={p.err} role="status" data-testid="billing-notice">
                {v.notice}{" "}
                <button className={p.textbtn} type="button" onClick={() => void act("dismiss", dismissNotice, "Notice dismissed.")}>
                  Dismiss
                </button>
              </div>
            )}
            {v.state === "past_due" && (
              <div className={p.help}>
                {v.firstMonth?.pending ? "Pro's first charge hasn't gone through yet." : "Razorpay is trying your card again."} Everything keeps working until {v.graceEndsAt ? shortDay(v.graceEndsAt) : "the grace period ends"}; then the workspace moves to Free.
                {v.paymentLink && owner && (
                  <>
                    {" "}
                    <a className={b.link} href={v.paymentLink} target="_blank" rel="noopener noreferrer">
                      Pay now
                    </a>
                  </>
                )}
              </div>
            )}
            {v.cancelAtPeriodEnd && v.currentPeriodEnd && !v.promo && <div className={p.help}>Cancelled. {v.plan ? PLAN_NAME[v.plan] : "The plan"} stays until {shortDay(v.currentPeriodEnd)}; then the workspace moves to Free. Nothing is deleted.</div>}
            {v.state === "free" && v.downgradedAt && (
              <div className={p.help}>
                {v.downgradeReason === "payment_failed" ? "The paid plan ended because a payment kept failing" : "The paid plan ended"} on {shortDay(v.downgradedAt)}. Nothing was deleted.
              </div>
            )}
            {v.seatSyncPending && (
              <div className={p.help}>{v.seatSyncError ? `Razorpay didn't take the new seat count: ${v.seatSyncError} Jade tries again every hour.` : "Telling Razorpay the new seat count. Jade tries again every hour if it can't."}</div>
            )}
          </div>
        </div>

        {v.state === "free" && v.free.limitsApply && (
          <div className={p.row} data-testid="free-usage">
            <div>
              <div className={p.label}>What Free includes</div>
              <div className={p.desc}>
                Checked when something new is made. Nothing is ever taken away.
                {v.overFreeLimits && " This workspace has more than Free includes, so only owners can make changes until it upgrades."}
              </div>
            </div>
            <div className={p.ctrl}>
              <ul className={b.usage}>
                <li data-over={v.over.projects}>{usageLine(v.free.usage.projects, v.free.limits.projects, "active projects")}</li>
                <li data-over={v.over.keys}>{usageLine(v.free.usage.keys, v.free.limits.keys, "active agent keys")}</li>
                <li data-over={v.over.people}>{peopleLine(v.free.usage.people, v.free.limits.people)}</li>
                <li>{v.free.limits.historyDays} days of agent-run history</li>
              </ul>
            </div>
          </div>
        )}
      </section>

      {owner && !live && v.state !== "exempt" && (
        <section className={p.section} aria-labelledby="choose-h">
          <h2 className={p.group} id="choose-h">
            Upgrade
          </h2>
          {!prices && <p className={p.err} style={{ paddingTop: 12 }}>Prices couldn&apos;t be loaded from Razorpay. Try again in a moment.</p>}
          <div className={p.row}>
            <div>
              <div className={p.label}>Pro</div>
              <div className={p.desc}>For one person. Unlimited projects, agent keys and run history.</div>
            </div>
            <div className={p.ctrl}>
              <div className={b.price}>{proPrice ? priceWords(proPrice, false) : "—"}</div>
              {founderOn && prices && <div className={p.help}>Founder price, for life. Usually {priceWords(prices.pro, false)}.</div>}
              <button className="btn primary" type="button" style={{ alignSelf: "flex-start" }} disabled={busy !== null || !prices} onClick={() => void choose("pro")}>
                {busy === "pro" ? "Opening Razorpay…" : "Choose Pro"}
              </button>
              {v.seats.billable + v.seats.viewers > 1 && <div className={p.help}>Pro is for one person: remove the others first, or choose Team.</div>}
              {code?.ok ? (
                <div className={p.help} data-testid="code-offer">
                  Code {code.code}: {code.label}{" "}
                  <button className={p.textbtn} type="button" disabled={busy !== null} onClick={() => setCode(null)}>
                    Remove
                  </button>
                </div>
              ) : codeOpen ? (
                <>
                  <form
                    className={p.inline}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void applyCode();
                    }}
                  >
                    <input className={`${p.input} ${p.mono}`} aria-label="Discount code" placeholder="Code" value={codeText} maxLength={64} autoComplete="off" spellCheck={false} autoCapitalize="characters" onChange={(e) => setCodeText(e.target.value)} aria-invalid={code ? !code.ok : undefined} style={{ flex: 1, maxWidth: 220 }} />
                    <button className="btn" type="submit" disabled={busy !== null || !codeText.trim()}>
                      {busy === "code" ? "Checking…" : "Apply"}
                    </button>
                  </form>
                  {code && !code.ok && (
                    <div className={p.err} role="alert" data-testid="code-error">
                      {code.message}
                    </div>
                  )}
                </>
              ) : (
                <button className={p.textbtn} type="button" style={{ alignSelf: "flex-start", paddingLeft: 0 }} onClick={() => setCodeOpen(true)}>
                  Have a code?
                </button>
              )}
            </div>
          </div>
          <div className={p.row}>
            <div>
              <div className={p.label}>Team</div>
              <div className={p.desc}>Seats are owners and members (at least 2). Viewers are free. Unlimited everything.</div>
            </div>
            <div className={p.ctrl}>
              <div className={b.price}>{teamPrice ? priceWords(teamPrice, true) : "—"}</div>
              {teamPrice && (
                <div className={p.help}>
                  {founderOn && prices ? `Founder price, for life. Usually ${priceWords(prices.team, true)}. ` : ""}
                  {teamSeats} seats now: {money(teamPrice.amountMinor * teamSeats, teamPrice.currency)}/{periodWord(teamPrice)}.
                </div>
              )}
              <button className="btn primary" type="button" style={{ alignSelf: "flex-start" }} disabled={busy !== null || !prices} onClick={() => void choose("team")}>
                {busy === "team" ? "Opening Razorpay…" : "Choose Team"}
              </button>
            </div>
          </div>
          {founderOn && prices && (
            <p className={b.founder} data-testid="founder-note">
              {v.founder.yours
                ? "You have the founder price, for life."
                : `Founder price for life: Pro ${priceWords(prices.founderPro, false)}, Team ${priceWords(prices.founderTeam, true)}. ${v.founder.left} of ${v.founder.total} left.`}
            </p>
          )}
          <p className={p.help} style={{ marginTop: 10 }}>Payments go through Razorpay. Cancel any time; nothing is ever deleted.</p>
          {testLine}
        </section>
      )}
      {owner && !live && v.state === "exempt" && testLine && <section className={p.section}>{testLine}</section>}

      {owner && live && (
        <section className={p.section} aria-labelledby="manage-h">
          <h2 className={p.group} id="manage-h">
            Manage
          </h2>
          {v.promo && (
            <div className={p.row} data-testid="code-month">
              <div>
                <div className={p.label}>Discount code</div>
                <div className={p.desc}>One month of Pro, paid once. It doesn&apos;t renew: when it ends, the workspace moves to Free. Nothing is deleted.</div>
              </div>
              <div className={p.ctrl}>
                <div className={p.value}>{v.currentPeriodEnd ? `Ends ${shortDay(v.currentPeriodEnd)}. Choose a plan after that.` : "Ends after one month."}</div>
              </div>
            </div>
          )}
          {!v.isTest && !v.promo && !v.firstMonth && (
            <>
              <div className={p.row}>
                <div>
                  <div className={p.label}>{v.plan === "team" ? "Switch to Pro" : "Switch to Team"}</div>
                  <div className={p.desc}>{v.plan === "team" ? "Pro is for one person: everyone else has to leave first." : "Team lets you invite people. Razorpay works out the difference for this month."}</div>
                </div>
                <div className={p.ctrl}>
                  <button className="btn" type="button" style={{ alignSelf: "flex-start" }} disabled={busy !== null} onClick={() => void act("switch", () => switchPlan(v.plan === "team" ? "pro" : "team"), v.plan === "team" ? "You're on Pro." : "You're on Team. You can invite people now.")}>
                    {busy === "switch" ? "Switching…" : v.plan === "team" ? "Switch to Pro" : "Switch to Team"}
                  </button>
                </div>
              </div>
              <div className={p.row}>
                <div>
                  <div className={p.label}>Card</div>
                  <div className={p.desc}>Razorpay doesn&apos;t let a card be swapped on a running plan.</div>
                </div>
                <div className={p.ctrl}>
                  {v.paymentLink ? (
                    <a className="btn" style={{ alignSelf: "flex-start" }} href={v.paymentLink} target="_blank" rel="noopener noreferrer">
                      Pay now
                    </a>
                  ) : (
                    <div className={p.value}>To change your card, cancel and subscribe again.</div>
                  )}
                </div>
              </div>
            </>
          )}
          {!v.promo && (
          <div className={p.row}>
            <div>
              <div className={p.label}>{v.isTest ? "Cancel test" : "Cancel plan"}</div>
              <div className={p.desc}>
                {v.isTest
                  ? "Ends the ₹10 test payment now. The workspace goes back to how it was before. Nothing is deleted."
                  : v.firstMonth && !v.firstMonth.pending
                    ? `Nothing more is charged. Pro stays until ${v.firstMonth.from ? shortDay(v.firstMonth.from) : "the end of your first month"}, the end of the month you paid for; then the workspace is on Free. Nothing is deleted.`
                    : v.cancelEndsNow
                    ? v.state === "past_due"
                      ? "The last payment failed, so no paid time is left: cancelling ends the plan now and the workspace moves to Free. Nothing is deleted."
                      : "This plan hasn't been charged yet: cancelling ends it now. Nothing is deleted."
                    : `The plan stays until ${v.paidThrough ? `${shortDay(v.paidThrough)}, the end of what you paid for` : "the end of what you paid for"}. Then the workspace is on Free. Nothing is deleted.`}
              </div>
            </div>
            <div className={p.ctrl}>
              {v.cancelAtPeriodEnd ? (
                <div className={p.value}>Cancelled{v.currentPeriodEnd ? `: ends ${shortDay(v.currentPeriodEnd)}` : ""}</div>
              ) : confirmCancel ? (
                <span className={p.ask} style={{ justifyContent: "flex-start" }}>
                  <span>{v.isTest ? "Cancel the test payment?" : `Cancel ${v.plan ? PLAN_NAME[v.plan] : "the plan"}?`}</span>
                  <button className={`btn ${p.dangerBtn}`} type="button" disabled={busy !== null} onClick={() => void act("cancel", cancelPlan, (n) => (n.state === "exempt" ? "Test cancelled. The workspace is exempt again." : n.state === "free" ? "Cancelled. The workspace is on Free now." : `Cancelled. Your plan stays until ${n.currentPeriodEnd ? shortDay(n.currentPeriodEnd) : "the end of what you paid for"}.`))}>
                    {busy === "cancel" ? "Cancelling…" : v.isTest ? "Cancel test" : "Cancel plan"}
                  </button>
                  <button className="btn" type="button" onClick={() => setConfirmCancel(false)}>
                    Keep it
                  </button>
                </span>
              ) : (
                <button className={`btn ${p.danger}`} type="button" style={{ alignSelf: "flex-start" }} onClick={() => setConfirmCancel(true)}>
                  {v.isTest ? "Cancel test" : "Cancel plan"}
                </button>
              )}
            </div>
          </div>
          )}
        </section>
      )}

      {owner && v.canResume && (
        <section className={p.section}>
          <div className={p.row}>
            <div>
              <div className={p.label}>Paused</div>
              <div className={p.desc}>Your plan is paused at Razorpay.</div>
            </div>
            <div className={p.ctrl}>
              <button className="btn primary" type="button" style={{ alignSelf: "flex-start" }} disabled={busy !== null} onClick={() => void act("resume", resumePlan, "Resumed.")}>
                Resume
              </button>
            </div>
          </div>
        </section>
      )}

      {(error || note) && (
        <p className={error ? p.err : p.saved} role={error ? "alert" : "status"} style={{ paddingTop: 12 }}>
          {error ?? note}
          {fallback && (
            <>
              {" "}
              <a className={b.link} href={fallback} target="_blank" rel="noopener noreferrer">
                Open Razorpay&apos;s page
              </a>
            </>
          )}
        </p>
      )}

      {owner && live && invoices && invoices.length > 0 && (
        <section className={p.section} aria-labelledby="inv-h">
          <h2 className={p.group} id="inv-h">
            Invoices
          </h2>
          <table className={m.table} aria-label="Invoices">
            <thead>
              <tr>
                <th>Date</th>
                <th className={m.hideS}>Period</th>
                <th>Amount</th>
                <th>Status</th>
                <th>
                  <span className="sr-only">Invoice</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((i) => (
                <tr key={i.id}>
                  <td>{i.date ? shortDay(i.date) : "—"}</td>
                  <td className={m.hideS}>{i.periodStart && i.periodEnd ? `${shortDay(i.periodStart)} – ${shortDay(i.periodEnd)}` : "—"}</td>
                  <td>{money(i.amountMinor, i.currency)}</td>
                  <td>{i.status === "paid" ? "Paid" : i.status === "issued" ? "Due" : i.status.charAt(0).toUpperCase() + i.status.slice(1)}</td>
                  <td>
                    {i.url && (
                      <a className={b.link} href={i.url} target="_blank" rel="noopener noreferrer">
                        View
                      </a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
