import type { Metadata } from 'next';
import Link from 'next/link';
import { CONTACT, LegalPage } from '../../components/legal';

export const metadata: Metadata = { title: 'Privacy policy · CreatorFlow AI' };

/** Privacy policy (NFR-CMP-01: platform-required disclosures; docs/11 §5; retention from docs/08 §4). Draft for counsel. */
export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy policy"
      intro="CreatorFlow AI is a production tool that agencies use to research, script, voice, render and publish short videos for their clients. This policy explains what data the service keeps, why, for how long, who else processes it and how to have it deleted."
    >
      <section aria-labelledby="p-what">
        <h2 id="p-what">What we store</h2>
        <ul>
          <li><b>Team members:</b> name, email, role and sign-in history (time and IP address) of the agency's users.</li>
          <li><b>Client contacts:</b> the name and email of the people who review videos, and the name they enter when they comment or approve.</li>
          <li><b>Content:</b> briefs, scripts, voice-overs, images, video renders, captions, review comments and approval decisions.</li>
          <li><b>Connected social accounts:</b> the account's id, name and handle, and the access tokens the platform issues. Tokens are encrypted (AES-256-GCM) and never shown again after connecting.</li>
          <li><b>Post performance:</b> daily totals the platforms report for each post we published (views, likes, comments, shares, watch time).</li>
        </ul>
        <p>We do <b>not</b> collect data about the people who watch the videos: analytics are aggregate numbers from the platforms. We do not sell data or use it for advertising.</p>
      </section>

      <section aria-labelledby="p-why">
        <h2 id="p-why">Why, and on what basis</h2>
        <p>We process this data to provide the service under the contract with each agency and its clients: making videos, getting them approved, publishing them where the client asked, and reporting how they perform. Security logs (sign-ins, key changes, approvals) are kept because we have a legitimate interest in protecting accounts and proving who approved what. We follow India's Digital Personal Data Protection Act, 2023, and the GDPR principles for any personal data of people in the EU.</p>
      </section>

      <section aria-labelledby="p-who">
        <h2 id="p-who">Who else processes it</h2>
        <ul>
          <li><b>AI providers</b> receive the text, images or audio needed for a step (for example a script to voice). Which providers are used is configured per workspace; they process the content under their own terms and do not get account data.</li>
          <li><b>YouTube:</b> CreatorFlow uses the <b>YouTube API Services</b> to upload videos and read their statistics. By connecting a YouTube channel you agree to the <a href="https://www.youtube.com/t/terms" rel="noopener noreferrer" target="_blank">YouTube Terms of Service</a>, and Google's handling of the data is described in the <a href="https://policies.google.com/privacy" rel="noopener noreferrer" target="_blank">Google Privacy Policy</a>. You can remove our access at any time from <a href="https://security.google.com/settings/security/permissions" rel="noopener noreferrer" target="_blank">Google security settings</a>.</li>
          <li><b>Meta (Instagram, Facebook, Threads)</b> receives the videos and captions we publish for you, under the <a href="https://www.facebook.com/privacy/policy/" rel="noopener noreferrer" target="_blank">Meta Privacy Policy</a>. You can remove the app in your Meta account settings; see <Link href="/data-deletion">data deletion</Link>.</li>
          <li><b>Infrastructure:</b> encrypted backups are stored with our storage provider (Cloudflare R2); emails are sent through our email provider.</li>
        </ul>
      </section>

      <section aria-labelledby="p-google">
        <h2 id="p-google">Google and YouTube data</h2>
        <p>When a client connects a YouTube channel, CreatorFlow asks Google for two permissions: <b>upload videos</b> (youtube.upload) and <b>view the channel</b> (youtube.readonly). We use them only to:</p>
        <ul>
          <li>read the channel&apos;s name and ID, so the team can see which channel a video goes to;</li>
          <li>upload the videos that were approved for that channel, with their title, description and AI-content label;</li>
          <li>read the view, like and comment counts of the videos we uploaded, for the client&apos;s report;</li>
          <li>after an interrupted upload, look through the channel&apos;s latest uploads so the same video is never posted twice.</li>
        </ul>
        <p>CreatorFlow&apos;s use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener noreferrer" target="_blank">Google API Services User Data Policy</a>, including the Limited Use requirements. Data from Google APIs is not sold, not used for advertising, not sent to AI providers and not used to train AI models. People at CreatorFlow do not read it, except with your permission, for security, or when the law requires it.</p>
        <p>YouTube statistics are kept while the channel stays connected. If the channel is disconnected or you revoke our access, its statistics are deleted within 7 days (YouTube allows at most 30). The record that a video was published stays in the client&apos;s project history.</p>
      </section>

      <section aria-labelledby="p-device">
        <h2 id="p-device">Cookies and your device</h2>
        <p>CreatorFlow sets only the cookie it needs to work: the sign-in session cookie. The browser also remembers small preferences on your device, such as the colour theme and the last project you opened. We use no advertising or tracking cookies and no third-party analytics.</p>
      </section>

      <section aria-labelledby="p-keep">
        <h2 id="p-keep">How long we keep it</h2>
        <ul>
          <li>Temporary render files: 24 hours. Files from failed or cancelled runs: 30 days.</li>
          <li>Final videos and approved versions: until the client leaves; then we export them on request and delete them within 30 days.</li>
          <li>Step logs: 30 days. Post statistics: 2 years, except YouTube statistics, which are deleted within 7 days of the channel being disconnected. Security audit log: 2 years.</li>
          <li>AI usage and budget records: 3 years, as financial records.</li>
          <li>Backups: 30 daily and 12 monthly copies, encrypted; deleted data disappears from backups as they expire.</li>
        </ul>
      </section>

      <section aria-labelledby="p-rights">
        <h2 id="p-rights">Your choices and rights</h2>
        <p>You can ask to see, correct, export or delete your personal data, or withdraw a platform connection, by writing to <a href={`mailto:${CONTACT}`}>{CONTACT}</a>. We answer within 30 days. Disconnecting a social account in CreatorFlow deletes its tokens immediately. If you are not satisfied with our answer, you can complain to the Data Protection Board of India or your local data protection authority.</p>
      </section>

      <section aria-labelledby="p-sec">
        <h2 id="p-sec">Security</h2>
        <p>Access is limited by role; passwords are hashed with Argon2id; keys and tokens are encrypted at rest; every sign-in, key change and approval is written to an append-only audit log; backups are encrypted and restore-tested regularly. If a breach affects your data we will tell you and the regulator without undue delay.</p>
      </section>
    </LegalPage>
  );
}
