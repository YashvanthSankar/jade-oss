import { JsonLd } from "@/components/site/JsonLd";
import { PricingPlans } from "@/components/site/Pricing";
import { siteHosted } from "@/lib/site/hosted";
import { siteMeta } from "@/lib/site/pages";
import { faqPage, softwareApplication } from "@/lib/site/schema";

export const metadata = siteMeta("/pricing");

/** `text` is the answer in plain words where `a` has links: the FAQPage structured data reads it. */
type Qa = { q: string; a: React.ReactNode; text?: string };

const FAQ: Qa[] = [
  {
    q: "What counts as a seat?",
    a: "On Team, every owner and member is a seat, with at least 2. Viewers are free. When someone joins, leaves or changes role, the seat count follows on its own.",
  },
  {
    q: "Do agents cost extra?",
    a: "No. Agent keys are never seats, and Pro and Team have unlimited agent keys. Free includes 2, so you can try a real agent before you pay.",
  },
  {
    q: "Can I cancel at any time?",
    a: (
      <>
        Yes, in two clicks under Settings → Billing. A paid-up plan runs to the end of the period you paid for, then the workspace moves to Free. See{" "}
        <a href="/docs/billing#managing-billing">Plans and billing</a>.
      </>
    ),
    text: "Yes, in two clicks under Settings → Billing. A paid-up plan runs to the end of the period you paid for, then the workspace moves to Free.",
  },
  {
    q: "What happens to my data if I stop paying?",
    a: "Nothing is deleted. The workspace moves to Free. If it holds more than Free allows, its billing owner keeps working, and everyone else can still sign in, see, search and export everything, read-only, until you choose a plan again.",
  },
  {
    q: "Can I run Jade on my own server?",
    a: (
      <>
        Yes, and it is free: no plans, no limits, no billing. Your data stays in your own database. See <a href="/docs/self-hosting">Self-hosting</a>.
      </>
    ),
    text: "Yes, and it is free: no plans, no limits, no billing. Your data stays in your own database.",
  },
  {
    q: "How do I pay?",
    a: "Through Razorpay's checkout, at the prices shown on this page. Every invoice is in Settings → Billing.",
  },
];

/** A self-hosted server sells nothing, so it answers only what applies to it. */
const SELF_HOST_FAQ: Qa[] = [
  { q: "What does it cost?", a: "Nothing. A self-hosted Jade has no plans, no limits and no billing: every person and every agent key is free." },
  { q: "Where does my data live?", a: "In your own Postgres database, on your own server. Nothing is sent to us." },
  {
    q: "How do I keep it up to date?",
    a: (
      <>
        Deploy the new version with the same script. See <a href="/docs/self-hosting#upgrades">Self-hosting</a>.
      </>
    ),
    text: "Deploy the new version with the same script.",
  },
];

/**
 * /pricing (Tasks 28, 29): on the hosted service, the plans (prices from this server's Razorpay plans, never typed in),
 * the founder line and a short FAQ. On a self-hosted server, which sells nothing, it says so and answers only the
 * self-host questions.
 */
export default function PricingPage() {
  const hosted = siteHosted();
  const faq = hosted ? FAQ : SELF_HOST_FAQ;
  return (
    <div data-page="pricing">
      <JsonLd data={[softwareApplication(), faqPage(faq.map((f) => ({ q: f.q, a: typeof f.a === "string" ? f.a : (f.text ?? "") })))]} />
      <section className="price" style={{ paddingTop: 0 }} aria-labelledby="pricing-h">
        <div className="frame">
          <header className="dhead" style={{ paddingBottom: 48 }}>
            <div className="eyebrow" data-rise="">
              Pricing
            </div>
            <h1 className="h1p" id="pricing-h" data-rise="">
              {hosted ? "Agents are unlimited. Pay for people." : "Self-hosted Jade is free."}
            </h1>
            <p className="lead-p" data-rise="" style={{ "--i": 1 } as React.CSSProperties}>
              {hosted ? "Start free. Pay when you outgrow it. Agents are never seats, and self-hosting is free." : "This server runs Jade on its own, and a self-hosted Jade is free."}
            </p>
          </header>
          <PricingPlans hosted={hosted} />
        </div>
      </section>
      <section className="faq band" aria-labelledby="faq-h">
        <div className="frame faq__grid">
          <h2 className="h2" id="faq-h" data-rise="">
            Questions
          </h2>
          <dl data-rise="" style={{ "--i": 1 } as React.CSSProperties}>
            {faq.map((f) => (
              <div key={f.q}>
                <dt>{f.q}</dt>
                <dd>{f.a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </div>
  );
}
