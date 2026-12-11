import { LegalPage } from "@/components/site/LegalPage";
import { siteMeta } from "@/lib/site/pages";
import { LEGAL } from "@/lib/legal";

export const metadata = siteMeta("/shipping");

export default function ShippingPage() {
  return (
    <LegalPage slug="shipping" title="Delivery policy" lead="Jade is a digital service. Nothing is shipped.">
      <h2>Instant access</h2>
      <p>
        When your payment succeeds, your plan starts at once and your workspace has access straight away, online. There is nothing to ship,
        no delivery charge and no waiting time.
      </p>
      <h2>If access does not start</h2>
      <p>
        If you paid and your plan did not start, email <a href={`mailto:${LEGAL.email}`}>{LEGAL.email}</a>. We reply within 2 working days and
        refund any failed or duplicate charge. See the <a href="/refunds">refund policy</a>.
      </p>
    </LegalPage>
  );
}
