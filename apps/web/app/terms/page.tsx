import type { Metadata } from 'next';
import Link from 'next/link';
import { CONTACT, LegalPage } from '../../components/legal';

export const metadata: Metadata = { title: 'Terms of service · CreatorFlow AI' };

/** Terms of service (NFR-CMP-01, NFR-CMP-04). Draft for counsel. */
export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of service"
      intro="These terms apply to agencies and their team members who use CreatorFlow AI, and to client reviewers who open review links. By using the service you agree to them."
    >
      <section aria-labelledby="t-service">
        <h2 id="t-service">The service</h2>
        <p>CreatorFlow AI turns a brief into short videos (research, script, voice-over, visuals, edit and quality check), lets your clients review and approve them, and publishes approved videos to the social accounts you connect. Nothing is published without an approval of that exact version.</p>
      </section>
      <section aria-labelledby="t-content">
        <h2 id="t-content">Your content and responsibilities</h2>
        <ul>
          <li>You keep the rights to your briefs, brand material and the videos made for you. You give us the permission needed to process and publish them for you.</li>
          <li>You are responsible for what you publish: it must be lawful, must not infringe anyone's rights, and must follow each platform's rules, including the <a href="https://www.youtube.com/t/terms" rel="noopener noreferrer" target="_blank">YouTube Terms of Service</a> and Meta's terms.</li>
          <li>Videos are made with AI. CreatorFlow labels them as AI-generated or altered on each platform by default; turn the label off only when nothing in the video is AI-generated or altered to look real.</li>
          <li>Review the result before approving it. AI output can be wrong or resemble existing work.</li>
        </ul>
      </section>
      <section aria-labelledby="t-accounts">
        <h2 id="t-accounts">Accounts and access</h2>
        <p>Keep passwords and review links private; anyone with a review link can view and approve that version until it expires or is revoked. Admins manage roles, budgets and connected accounts and are responsible for who has access.</p>
      </section>
      <section aria-labelledby="t-fees">
        <h2 id="t-fees">Plans, fees and AI costs</h2>
        <p>Plans, prices and overage are shown under Billing. Upgrades start at once and are prorated; downgrades and cancellations take effect at the end of the billing period. AI provider costs are capped by the budgets you set; a step that would pass a cap waits instead of spending.</p>
      </section>
      <section aria-labelledby="t-limits">
        <h2 id="t-limits">Availability and liability</h2>
        <p>We work to keep the service available and your data safe (encrypted backups, tested restores, crash-safe runs) but cannot guarantee uninterrupted service or that platforms accept every post. To the extent the law allows, our liability is limited to the fees paid in the 12 months before the claim.</p>
      </section>
      <section aria-labelledby="t-end">
        <h2 id="t-end">Ending the service</h2>
        <p>You can stop at any time. When a client leaves, we export its videos, scripts and comments on request and delete them within 30 days, as described in the <Link href="/privacy">privacy policy</Link>. We may suspend accounts that break these terms or a platform's rules.</p>
      </section>
      <section aria-labelledby="t-contact">
        <h2 id="t-contact">Changes and contact</h2>
        <p>We will tell admins about material changes at least 14 days ahead. Questions: <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.</p>
      </section>
    </LegalPage>
  );
}
