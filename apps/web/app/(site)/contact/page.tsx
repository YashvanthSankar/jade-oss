import { LegalPage } from "@/components/site/LegalPage";
import { siteMeta } from "@/lib/site/pages";
import { LEGAL } from "@/lib/legal";

export const metadata = siteMeta("/contact");

export default function ContactPage() {
  return (
    <LegalPage slug="contact" title="Contact us" lead="Questions, billing problems, deletion requests: write to us.">
      <h2>Email</h2>
      <p>
        <a href={`mailto:${LEGAL.email}`}>{LEGAL.email}</a>
      </p>
      <p>We reply within 2 working days.</p>
      <h2>Who we are</h2>
      <p>
        {LEGAL.brand} is run by {LEGAL.name}, {LEGAL.city}, {LEGAL.country}.
      </p>
      <h2>Useful links</h2>
      <ul>
        <li>
          <a href="/refunds">Cancellation and refunds</a>
        </li>
        <li>
          <a href="/privacy">Privacy and data deletion</a>
        </li>
        <li>
          <a href="/terms">Terms of service</a>
        </li>
      </ul>
    </LegalPage>
  );
}
