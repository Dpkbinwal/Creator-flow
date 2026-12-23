'use client';
// Data deletion instructions (Meta App Review: "Data Deletion Instructions URL") and the status page Meta links people
// to after its data deletion callback (?code=CONFIRMATION_CODE).
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { CONTACT, LegalPage } from '../../components/legal';
import type { DataDeletionStatus } from '../../lib/api';

export default function DataDeletionPage() {
  return (
    <LegalPage
      title="Delete your data"
      intro="You can remove CreatorFlow's access to your social accounts and have the data we hold about you deleted at any time. Here is how, and how to check a request you already made."
    >
      <Suspense fallback={null}><StatusLookup /></Suspense>
      <section aria-labelledby="d-meta">
        <h2 id="d-meta">Instagram, Facebook or Threads</h2>
        <ul>
          <li>Open Facebook → <b>Settings and privacy → Settings → Apps and websites</b> (or Instagram → <b>Settings → Website permissions → Apps and websites</b>).</li>
          <li>Find <b>CreatorFlow AI</b> and choose <b>Remove</b>, then <b>Send request</b> to delete your data.</li>
          <li>Meta sends us the request. We delete the access tokens for your accounts at once, disconnect them and stop any scheduled posts. Meta shows you a confirmation code; enter it above to check the status.</li>
        </ul>
      </section>
      <section aria-labelledby="d-yt">
        <h2 id="d-yt">YouTube</h2>
        <p>Remove CreatorFlow from your <a href="https://security.google.com/settings/security/permissions" rel="noopener noreferrer" target="_blank">Google account's third-party access</a>. Our access ends immediately; the next time we try to use it the account shows as disconnected and its tokens are deleted.</p>
      </section>
      <section aria-labelledby="d-other">
        <h2 id="d-other">Everything else</h2>
        <p>Workspace owners and admins can do this themselves in <b>Settings → Your data</b>: export the whole workspace, or (owners) delete it, with 30 days to change your mind. A client's data is exported or removed from that client's page (<b>Export data</b>, or <b>Export and remove</b>).</p>
        <p>To delete your own team account or review comments you left, write to <a href={`mailto:${CONTACT}`}>{CONTACT}</a> from the email address involved. We confirm within 30 days. Videos already published stay on the platforms until you delete them there.</p>
      </section>
    </LegalPage>
  );
}

function StatusLookup() {
  const params = useSearchParams();
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<DataDeletionStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function look(c: string) {
    const v = c.trim().toUpperCase();
    if (!/^[A-F0-9]{12}$/.test(v)) { setError('A confirmation code has 12 letters and digits (A–F, 0–9).'); setStatus(null); return; }
    setBusy(true); setError(null);
    try {
      const r = await fetch(`/api/v1/data-deletion/${v}`);
      if (r.status === 404) { setStatus(null); setError('No request with this code. Check the code Meta showed you.'); return; }
      if (!r.ok) throw new Error();
      setStatus((await r.json()) as DataDeletionStatus);
    } catch {
      setError('Could not check the status right now. Try again in a minute.');
    } finally { setBusy(false); }
  }
  useEffect(() => {
    const c = params.get('code');
    if (c) { setCode(c); void look(c); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  return (
    <section aria-labelledby="d-status" className="rounded-card border border-line bg-surface p-5">
      <h2 id="d-status">Check a deletion request</h2>
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void look(code); }}>
        <div>
          <label htmlFor="del-code" className="mb-1.5 block text-sm font-medium text-fg-2">Confirmation code</label>
          <input id="del-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false}
            className="h-9 w-52 rounded-ctl border border-line-2 bg-surface px-3 font-mono uppercase text-fg focus:border-accent focus:outline-none" />
        </div>
        <button type="submit" disabled={busy} className="inline-flex h-9 items-center rounded-ctl bg-ink px-3.5 text-base font-medium text-ink-fg hover:opacity-90 disabled:opacity-50">{busy ? 'Checking…' : 'Check status'}</button>
      </form>
      <div aria-live="polite">
        {error && <p className="mt-3 text-sm text-bad">{error}</p>}
        {status && (
          <p className="mt-3 rounded-ctl bg-ok-soft px-3 py-2 text-sm" data-testid="deletion-status">
            <b className="font-medium">{status.status === 'completed' ? 'Done.' : 'Nothing to delete.'}</b>{' '}
            {status.status === 'completed'
              ? `We removed the access tokens for ${status.accounts} connected account${status.accounts === 1 ? '' : 's'} and disconnected ${status.accounts === 1 ? 'it' : 'them'} on ${new Date(status.completedAt ?? status.requestedAt).toLocaleDateString('en-US', { dateStyle: 'medium' })}.`
              : 'We held no connected accounts for this person when the request arrived.'}
          </p>
        )}
      </div>
    </section>
  );
}
