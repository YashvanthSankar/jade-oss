import { LegalPage } from "@/components/site/LegalPage";
import { siteMeta } from "@/lib/site/pages";
import { LEGAL } from "@/lib/legal";

export const metadata = siteMeta("/privacy");

export default function PrivacyPage() {
  return (
    <LegalPage slug="privacy" title="Privacy policy" lead="What we keep, why, and who else touches it.">
      <h2>Who is responsible</h2>
      <p>
        {LEGAL.name} ({LEGAL.brand}), {LEGAL.city}, {LEGAL.country}. Contact: <a href={`mailto:${LEGAL.email}`}>{LEGAL.email}</a>.
      </p>
      <h2>What we collect</h2>
      <ul>
        <li>Your account email and name.</li>
        <li>Your workspace content: tasks, projects and project memory.</li>
        <li>Agent activity logs: what your agents did through your API keys.</li>
        <li>Billing records from Razorpay. We never see or store your card numbers.</li>
        <li>If you add your own AI key, we store it encrypted and use it only for your requests.</li>
      </ul>
      <h2>Who processes it</h2>
      <ul>
        <li>Razorpay processes payments.</li>
        <li>Resend sends our sign-in and account emails.</li>
        <li>Google, only if you choose Google sign-in.</li>
        <li>Hosting is on our own server (a VPS).</li>
      </ul>
      <p>We do not sell your data, we show no ads, and we use no third-party analytics.</p>
      <h2>Cookies</h2>
      <p>One session cookie that keeps you signed in, and a short-lived cookie used while you sign in with a code. Nothing else.</p>
      <h2>Deletion</h2>
      <p>
        Email <a href={`mailto:${LEGAL.email}`}>{LEGAL.email}</a> and we will delete your account and workspace data within 30 days. Billing
        records may be kept where the law requires it.
      </p>
      <h2>Changes</h2>
      <p>If this policy changes in a way that matters, we will update the date at the top of this page.</p>
    </LegalPage>
  );
}
