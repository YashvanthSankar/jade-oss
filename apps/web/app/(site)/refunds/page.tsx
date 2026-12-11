import { LegalPage } from "@/components/site/LegalPage";
import { siteMeta } from "@/lib/site/pages";
import { LEGAL } from "@/lib/legal";

export const metadata = siteMeta("/refunds");

export default function RefundsPage() {
  return (
    <LegalPage slug="refunds" title="Cancellation and refund policy" lead="Cancel whenever you like. Ask within 7 days and you get your money back.">
      <h2>Plans</h2>
      <p>
        Free costs nothing. Pro is ₹999 a month. Team is ₹799 per seat a month, with a minimum of 2 seats. The founder price is ₹499 a month for
        the first 10 workspaces. Prices are in Indian rupees, have no hidden fees, and taxes apply as required. They are billed monthly
        through Razorpay subscriptions.
      </p>
      <h2>Cancelling</h2>
      <p>
        Cancel any time from Settings, then Billing. Your plan stays active until the end of the period you have paid for, then the workspace
        drops to Free. Nothing is deleted when you downgrade.
      </p>
      <h2>Refunds</h2>
      <ul>
        <li>Ask within 7 days of the first payment of a plan and you get a full refund.</li>
        <li>After that, we do not refund partial months.</li>
        <li>Duplicate or failed charges are always refunded.</li>
      </ul>
      <p>Refunds go back to the original payment method in 5 to 7 working days.</p>
      <h2>How to ask</h2>
      <p>
        Email <a href={`mailto:${LEGAL.email}`}>{LEGAL.email}</a> from the address on your account. We reply within 2 working days.
      </p>
    </LegalPage>
  );
}
