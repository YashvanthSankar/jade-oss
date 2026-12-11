"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { getPricing, money, periodWord, type Pricing as PricingData } from "@/lib/billing";
import { approxUsd, INR_PER_USD } from "@/lib/site/usd";

/**
 * Pricing (Tasks 27–29): Free, Pro and Team, with Pro and Team at the prices of this server's Razorpay plans (never
 * typed in here), the founder price while places are left (the real count), and self-hosting. Until billing is set up
 * on the server there is nothing to show. Drawn twice from the same cards: the home page's teaser (`PricingTeaser`) and
 * the /pricing page (`PricingPlans`).
 */

/** The public pricing, once loaded: null while loading, `false` when this server sells no plans. */
export function usePricing(): PricingData | null | false {
  const [data, setData] = useState<PricingData | null | false>(null);
  useEffect(() => {
    getPricing()
      .then((d) => setData(d.configured && d.prices ? d : false))
      .catch(() => setData(false));
  }, []);
  return data;
}

/** What each plan includes, in the same words everywhere. */
export const PLAN_POINTS = {
  free: ["1 person", "3 projects", "2 agent keys", "Memory, leases, checkpoints"],
  pro: ["1 person", "Unlimited projects and agents", "Full mission control history", "Everything in Free"],
  team: ["Everyone on your team", "Shared memory review", "Roles and private projects", "Viewers are free"],
} as const;

function Amount({ data, plan, per }: { data: PricingData | null; plan: "free" | "pro" | "team"; per?: string }) {
  if (!data?.prices) return <span className="amt__wait" aria-label="Loading price" />;
  const p = plan === "free" ? null : data.prices[plan];
  const usd = p ? approxUsd(p.amountMinor, p.currency) : null;
  return (
    <>
      <b data-price={plan}>{p ? money(p.amountMinor, p.currency) : money(0, data.prices.pro.currency)}</b>
      {p && per !== undefined && (
        <span>
          /{per}
          {periodWord(p)}
        </span>
      )}
      {usd && (
        <span className="amt__usd" title={`Approximate, at ₹${INR_PER_USD} to the dollar`}>
          {usd}
        </span>
      )}
    </>
  );
}

/** Who each plan is for, in one line. */
const FOR = { free: "For trying it on a few repos.", pro: "For one person running many agents.", team: "For a team sharing projects and agents." } as const;

function Plans({ data, start }: { data: PricingData | null; start: string }) {
  const card = (plan: "free" | "pro" | "team", name: string, cta: string, per: string | undefined, i: number) => (
    <div className={`plan${plan === "pro" ? " plan--hi" : ""}`} data-rise="" style={{ "--i": i } as React.CSSProperties}>
      <h3>{name}</h3>
      <p className="amt">
        <Amount data={data} plan={plan} per={per} />
      </p>
      <p className="plan__for">{FOR[plan]}</p>
      <ul>
        {PLAN_POINTS[plan].map((t) => (
          <li key={t}>
            <Icon name="check" size={15} />
            {t}
          </li>
        ))}
      </ul>
      <a className={`btn lg${plan === "pro" ? " primary" : ""}`} href={start}>
        {cta}
      </a>
    </div>
  );
  return (
    <>
      {card("free", "Free", "Start free", undefined, 0)}
      {card("pro", "Pro", "Start with Pro", "", 1)}
      {card("team", "Team", "Start with Team", "seat/", 2)}
    </>
  );
}

/** Prices are in rupees; the dollar figures beside them are a guide only. */
function UsdNote({ data }: { data: PricingData | null }) {
  if (!data?.prices || data.prices.pro.currency.toUpperCase() !== "INR") return null;
  return (
    <p className="usd-note">
      Prices in Indian rupees. Dollar amounts are approximate, at ₹{INR_PER_USD} to the dollar; your card’s bank converts at its own rate.
    </p>
  );
}

function Founder({ data, testId }: { data: PricingData; testId: string }) {
  const p = data.prices!;
  if (data.left <= 0) return null;
  return (
    <p className="founder" data-testid={testId}>
      Founder price, for life, for the first {data.total} workspaces: Pro <b>{money(p.founderPro.amountMinor, p.founderPro.currency)}</b> per {periodWord(p.founderPro)}, Team{" "}
      <b>{money(p.founderTeam.amountMinor, p.founderTeam.currency)}</b> a seat per {periodWord(p.founderTeam)}.
      <span className="founder__left">
        {" "}
        {data.left} of {data.total} left.
      </span>
    </p>
  );
}

/** The home page's pricing (hosted only): the three plans, the founder line and a link to /pricing. */
export function PricingTeaser() {
  const data = usePricing();
  if (data === false) return null;
  return (
    <section className="price" id="pricing" data-testid="pricing" aria-labelledby="price-h" aria-busy={data === null}>
      <div className="frame">
        <div className="sechead">
          <p className="eyebrow" data-rise="">
            04 · Pricing
          </p>
          <h2 className="h2" id="price-h" data-rise="">
            Agents are unlimited. Pay for people.
          </h2>
          <p className="lede" data-rise="" style={{ "--i": 1 } as React.CSSProperties}>
            Start free. Upgrade when your team does. Self-hosting is free.
          </p>
        </div>
        <div className="plans">
          <Plans data={data} start="/signup" />
        </div>
        {data && <Founder data={data} testId="founder-landing" />}
        <UsdNote data={data || null} />
        <p className="self" data-rise="">
          Prefer your own server?{" "}
          <a className="link" href="/docs/self-hosting">
            Self-host Jade free.
          </a>
        </p>
        <p className="price__more" data-rise="">
          <Link className="more" href="/pricing">
            Plans and questions
            <Icon name="handoff" size={14} />
          </Link>
        </p>
      </div>
    </section>
  );
}

/** The /pricing page's plans. On a server that sells no plans, says so. */
export function PricingPlans({ hosted }: { hosted: boolean }) {
  const data = usePricing();
  if (data === false) {
    return hosted ? (
      <p className="note-p" data-testid="pricing-none">
        Billing isn&apos;t set up on this server yet, so there is nothing to pay. <a href="/docs/billing">Plans and billing</a>.
      </p>
    ) : (
      <p className="note-p" data-testid="pricing-none">
        There is nothing to pay here: no plans and no limits. <a href="/docs/self-hosting">How to self-host</a>.
      </p>
    );
  }
  return (
    <>
      <div className="plans" data-testid="pricing-plans" aria-busy={data === null}>
        <Plans data={data} start={hosted ? "/signup" : "/#request"} />
      </div>
      {data && <Founder data={data} testId="founder-pricing" />}
      <UsdNote data={data || null} />
      <p className="self" data-rise="">
        Prefer your own server?{" "}
        <a className="link" href="/docs/self-hosting">
          Self-host Jade free.
        </a>
      </p>
    </>
  );
}
