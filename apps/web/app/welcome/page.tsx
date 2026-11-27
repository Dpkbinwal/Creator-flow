import type { Metadata } from 'next';
import Link from 'next/link';
import { Mark } from '../../components/auth-shell';
import { CONTACT } from '../../components/legal';

export const metadata: Metadata = {
  title: 'CreatorFlow AI · AI short-video studio for agencies',
  description: 'CreatorFlow AI helps agencies make short videos for their clients, get them approved, and publish them to the clients\' own YouTube, Instagram, Facebook and Threads accounts.',
};

/**
 * Public homepage (no sign-in). Google's OAuth verification and Meta's App Review need a page that says what the app
 * does and how it uses the data it asks for, links the privacy policy, and is not just a login screen. Signed-out
 * visitors to "/" land here.
 */
const STEPS = [
  ['Plan', 'An agency sets up a project for each client with a topic and a posting schedule, for example three videos a day.'],
  ['Make', 'CreatorFlow researches ideas on that topic, writes the script, records the voice-over and edits a short vertical video.'],
  ['Approve', 'A team member or the client reviews each video. Nothing is published without an approval of that exact version.'],
  ['Publish', 'Approved videos are posted at their scheduled time to the social accounts the client connected.'],
] as const;

export default function WelcomePage() {
  return (
    <div className="min-h-screen bg-bg text-fg">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <Mark className="h-8 w-8" />
            <span className="whitespace-nowrap font-semibold tracking-tight">CreatorFlow AI</span>
          </div>
          <nav aria-label="Account" className="flex shrink-0 items-center gap-1 sm:gap-2">
            <Link href="/login" className="inline-flex h-9 items-center whitespace-nowrap rounded-ctl px-2.5 text-sm font-medium text-fg-2 hover:text-fg sm:px-3">Sign in</Link>
            <Link href="/signup" className="inline-flex h-9 items-center whitespace-nowrap rounded-ctl bg-ink px-3.5 text-sm font-medium text-ink-fg hover:opacity-90">
              <span className="sm:hidden">Sign up</span><span className="hidden sm:inline">Create an account</span>
            </Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="mx-auto max-w-5xl px-4 pb-12 pt-14 sm:px-6 sm:pt-20">
          <p className="text-sm font-medium text-accent">AI short-video studio for agencies</p>
          <h1 className="mt-3 max-w-3xl text-[32px] font-semibold leading-[1.12] tracking-[-0.02em] sm:text-[44px]">
            Make, approve and publish your clients&apos; short videos in one place.
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-7 text-fg-2">
            CreatorFlow AI is a production tool for marketing agencies. It turns a client&apos;s topic into finished short
            videos, gets them approved by the team or the client, and posts them on schedule to that client&apos;s own
            YouTube, Instagram, Facebook and Threads accounts.
          </p>
        </section>

        <section aria-labelledby="w-how" className="border-y border-line bg-surface">
          <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
            <h2 id="w-how" className="text-xl font-semibold tracking-tight">How it works</h2>
            <ol className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {STEPS.map(([t, d], i) => (
                <li key={t} className="rounded-card border border-line bg-bg p-5">
                  <span className="font-mono text-xs text-fg-3">{String(i + 1).padStart(2, '0')}</span>
                  <p className="mt-1 font-medium">{t}</p>
                  <p className="mt-1.5 text-sm leading-6 text-fg-2">{d}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="w-data" className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
          <h2 id="w-data" className="text-xl font-semibold tracking-tight">How we use your social accounts</h2>
          <div className="mt-6 grid gap-4 md:grid-cols-2">
            <div className="rounded-card border border-line bg-surface p-5">
              <h3 className="font-medium">YouTube</h3>
              <p className="mt-2 text-sm leading-6 text-fg-2">
                When a client connects a YouTube channel, CreatorFlow uses the YouTube API Services to read the
                channel&apos;s name and ID, to upload the videos approved for that channel (with their title,
                description and AI-content label), to read those videos&apos; view, like and comment counts for the
                client&apos;s report, and, if an upload was interrupted, to check the channel&apos;s latest uploads so the
                same video is never posted twice. We do not change or delete anything else on the channel. You can remove our access at any time in your{' '}
                <a className="text-accent underline underline-offset-2" href="https://security.google.com/settings/security/permissions" rel="noopener noreferrer" target="_blank">Google account settings</a>.
              </p>
            </div>
            <div className="rounded-card border border-line bg-surface p-5">
              <h3 className="font-medium">Instagram, Facebook and Threads</h3>
              <p className="mt-2 text-sm leading-6 text-fg-2">
                For a connected Instagram professional account, Facebook Page or Threads profile, CreatorFlow publishes
                the approved videos with their captions and reads the posts&apos; basic statistics. We do not read
                messages, followers or other people&apos;s content. You can remove the app in your Meta settings; see{' '}
                <Link className="text-accent underline underline-offset-2" href="/data-deletion">data deletion</Link>.
              </p>
            </div>
          </div>
          <p className="mt-6 text-sm leading-6 text-fg-2">
            Access tokens are encrypted and never shown again. We do not sell data or use it for advertising. Read the
            full <Link className="text-accent underline underline-offset-2" href="/privacy">privacy policy</Link> and{' '}
            <Link className="text-accent underline underline-offset-2" href="/terms">terms of service</Link>.
          </p>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-sm text-fg-3 sm:px-6">
          <p>© {new Date().getFullYear()} CreatorFlow AI · <a className="hover:text-fg" href={`mailto:${CONTACT}`}>{CONTACT}</a></p>
          <nav aria-label="Legal" className="flex gap-4">
            <Link href="/privacy" className="hover:text-fg">Privacy</Link>
            <Link href="/terms" className="hover:text-fg">Terms</Link>
            <Link href="/data-deletion" className="hover:text-fg">Data deletion</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
