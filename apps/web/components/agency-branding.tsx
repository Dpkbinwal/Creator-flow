'use client';
// docs/38 §3.9: the agency's name and logo at the top of every client report (page, PDF, email "from" name). Set once
// per workspace by an admin; white label on a report link also removes the "with CreatorFlow" line.
// The logo is uploaded to the Media Library (POST /media/uploads), like the brand kit logo.
import type { ReportBrandingView } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, getCsrf } from '../lib/api';
import { Icon } from './icons';
import { Button, Card, ErrorBanner, Field, Input, Skeleton } from './ui';

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const LOGO_MAX = 5 * 1024 * 1024;

export function AgencyBrandingCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['report-branding'], queryFn: async () => (await api<ReportBrandingView>('/report-branding')).data });
  const [name, setName] = useState('');
  const [logo, setLogo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (q.data) { setName(q.data.agencyName ?? ''); setLogo(q.data.agencyLogoAssetId); } }, [q.data]);
  const dirty = !!q.data && (name.trim() !== (q.data.agencyName ?? '') || logo !== q.data.agencyLogoAssetId);
  const save = useMutation({
    mutationFn: async () => (await api<ReportBrandingView>('/report-branding', { method: 'PUT', body: { agencyName: name.trim() || null, agencyLogoAssetId: logo } })).data,
    onSuccess: (d) => { qc.setQueryData(['report-branding'], d); void qc.invalidateQueries({ queryKey: ['report-preview'] }); setSaved(true); },
  });
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};

  async function upload(file: File) {
    setProblem(null);
    if (!LOGO_TYPES.includes(file.type)) return setProblem('Use a PNG, JPEG or WebP image.');
    if (file.size > LOGO_MAX) return setProblem('The logo is larger than 5 MB.');
    setBusy(true);
    try {
      const csrf = getCsrf();
      const r = await fetch(`/api/v1/media/uploads?${new URLSearchParams({ filename: file.name.slice(0, 200) })}`, {
        method: 'POST', body: file, credentials: 'include', headers: { 'Content-Type': file.type, Accept: 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) },
      });
      const body = await r.json().catch(() => null) as { id?: string; error?: { message?: string } } | null;
      if (!r.ok || !body?.id) throw new Error(body?.error?.message ?? `Upload failed (${r.status}).`);
      setLogo(body.id);
      setSaved(false);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  if (q.isLoading) return <Card className="p-5"><Skeleton className="h-28" /></Card>;
  return (
    <Card className="p-5" data-testid="agency-branding">
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Agency name" hint={`Shown at the top of every client report. Empty = the workspace name (${q.data?.workspaceName ?? ''}).`} error={fe.agencyName}>
          <Input value={name} maxLength={80} placeholder={q.data?.workspaceName} onChange={(e) => { setName(e.target.value); setSaved(false); }} />
        </Field>
        <Field group label="Agency logo" hint="A square PNG with a transparent background works best." error={problem ?? fe.agencyLogoAssetId}>
          <div className="flex flex-wrap items-center gap-3">
            <span className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-[10px] border border-line-2 bg-surface-2">
              {logo
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={`/api/v1/media/${logo}/file`} alt="Agency logo" className="max-h-12 max-w-12 object-contain" />
                : <Icon name="image" className="h-5 w-5 text-fg-3" />}
            </span>
            <input ref={input} type="file" accept={LOGO_TYPES.join(',')} className="sr-only" aria-label="Upload an agency logo" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
            <Button type="button" variant="secondary" disabled={busy} onClick={() => input.current?.click()}><Icon name="upload" className="h-4 w-4" />{busy ? 'Uploading…' : logo ? 'Replace logo' : 'Upload logo'}</Button>
            {logo && <Button type="button" variant="ghost" disabled={busy} onClick={() => { setLogo(null); setSaved(false); }}>Remove</Button>}
          </div>
        </Field>
        {!Object.keys(fe).length && <ErrorBanner error={save.error} />}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={!dirty || save.isPending || busy}>{save.isPending ? 'Saving…' : 'Save branding'}</Button>
          {saved && !dirty && <span role="status" className="inline-flex items-center gap-1.5 text-sm text-ok"><Icon name="check" className="h-4 w-4" />Saved</span>}
        </div>
        <p className="text-xs text-fg-3">Reports say &ldquo;Prepared by {name.trim() || q.data?.workspaceName} with CreatorFlow&rdquo;. Turn on white label on a report link to drop &ldquo;with CreatorFlow&rdquo;.</p>
      </form>
    </Card>
  );
}
