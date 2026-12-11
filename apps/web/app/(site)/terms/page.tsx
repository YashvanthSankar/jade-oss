import { LegalPage } from "@/components/site/LegalPage";
import { siteMeta } from "@/lib/site/pages";
import { LEGAL, SITE_URL } from "@/lib/legal";

export const metadata = siteMeta("/terms");

export default function TermsPage() {
  return (
    <LegalPage slug="terms" title="Terms of service" lead={`These terms cover your use of Jade at ${SITE_URL}.`}>
      <h2>Who we are</h2>
      <p>
        {LEGAL.brand} is run by {LEGAL.name}, {LEGAL.city}, {LEGAL.country}. In these terms, “we” means that seller. “You” means the person or
        company that creates a workspace.
      </p>
      <h2>The service</h2>
      <p>
        Jade is a hosted web service at {SITE_URL}. It is mission control for coding agents: tasks, project memory, checkpoints and agent
        activity. You can also self-host Jade for free; these terms cover only the hosted service.
      </p>
      <h2>Your account</h2>
      <ul>
        <li>Give us a real email address and keep your sign-in and API keys private.</li>
        <li>You are responsible for what happens under your account and your agents’ keys.</li>
        <li>You must be able to enter a binding contract where you live.</li>
      </ul>
      <h2>Plans and payment</h2>
      <p>
        Plans, prices and billing are on the <a href="/pricing">pricing page</a>. Prices are in Indian rupees, plus taxes where they apply, and
        are billed monthly through Razorpay subscriptions. Cancellation and refunds are in the <a href="/refunds">refund policy</a>.
      </p>
      <h2>Acceptable use</h2>
      <ul>
        <li>No illegal content, and nothing that infringes other people’s rights.</li>
        <li>No abuse of the API: rate limits apply, and you must not try to get around them or probe other workspaces.</li>
        <li>No attacks on the service or on other users.</li>
      </ul>
      <p>We may suspend an account that abuses the service. Where we can, we will tell you why first.</p>
      <h2>Your content</h2>
      <p>
        What you put in your workspace is yours. You give us only the permission needed to store it and show it back to you and the people
        you invite. How we handle it is in the <a href="/privacy">privacy policy</a>.
      </p>
      <h2>No warranty</h2>
      <p>The service is provided “as is”. We work hard to keep it running, but we do not promise it will be uninterrupted or error-free.</p>
      <h2>Limit of liability</h2>
      <p>
        To the extent the law allows, our total liability to you for any claim is limited to the fees you paid us in the 3 months before the
        claim arose.
      </p>
      <h2>Ending these terms</h2>
      <p>You can stop using Jade and cancel at any time. We may end the service for an account that breaks these terms.</p>
      <h2>Governing law</h2>
      <p>
        These terms are governed by the laws of {LEGAL.country}. The courts of {LEGAL.city} have jurisdiction over any dispute.
      </p>
      <h2>Contact</h2>
      <p>
        Questions about these terms: <a href={`mailto:${LEGAL.email}`}>{LEGAL.email}</a>.
      </p>
    </LegalPage>
  );
}
