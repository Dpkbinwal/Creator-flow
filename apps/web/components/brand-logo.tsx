'use client';
// FR-WS-02 / FR-REN-01: the client's logo in the brand kit, and the "open and close every video on the logo" switch.
// The logo is uploaded to the workspace's Media Library (POST /media/uploads, like any upload), then the brand kit
// points at it. PNG with transparency works best; JPEG and WebP are accepted.
import { useRef, useState } from 'react';
import { getCsrf } from '../lib/api';
import { cx } from './content';
import { Icon } from './icons';
import { Button } from './ui';

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const LOGO_MAX = 5 * 1024 * 1024;

export function BrandLogoField({ assetId, onChange, introOutro, onIntroOutro, background, error }: {
  assetId: string; onChange: (id: string) => void;
  introOutro: boolean; onIntroOutro: (on: boolean) => void;
  background: string; error?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function upload(file: File) {
    setProblem(null);
    if (!LOGO_TYPES.includes(file.type)) return setProblem('Use a PNG, JPEG or WebP image.');
    if (file.size > LOGO_MAX) return setProblem('The logo is larger than 5 MB.');
    setBusy(true);
    try {
      const qs = new URLSearchParams({ filename: file.name.slice(0, 200) });
      const csrf = getCsrf();
      const r = await fetch(`/api/v1/media/uploads?${qs}`, {
        method: 'POST', body: file, credentials: 'include',
        headers: { 'Content-Type': file.type, Accept: 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) },
      });
      const body = await r.json().catch(() => null) as { id?: string; error?: { message?: string } } | null;
      if (!r.ok || !body?.id) throw new Error(body?.error?.message ?? `Upload failed (${r.status}).`);
      onChange(body.id);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  const shown = problem ?? error ?? null;
  return (
    <div className="grid gap-3" data-testid="brand-logo">
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid h-16 w-28 shrink-0 place-items-center overflow-hidden rounded-ctl border border-line-2" style={{ background: /^#[0-9a-f]{6}$/i.test(background) ? background : undefined }}>
          {assetId
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={`/api/v1/media/${assetId}/file`} alt="Brand logo" className="max-h-12 max-w-24 object-contain" />
            : <Icon name="image" className="h-5 w-5 text-fg-3" />}
        </span>
        <div className="flex flex-wrap gap-2">
          <input ref={input} type="file" accept={LOGO_TYPES.join(',')} className="sr-only" aria-label="Upload a logo" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
          <Button type="button" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
            <Icon name="upload" className="h-4 w-4" />{busy ? 'Uploading…' : assetId ? 'Replace logo' : 'Upload logo'}
          </Button>
          {assetId && <Button type="button" variant="ghost" disabled={busy} onClick={() => { onChange(''); onIntroOutro(false); }}>Remove</Button>}
        </div>
      </div>
      {shown && <p role="alert" className="text-sm text-bad">{shown}</p>}
      <button type="button" role="switch" aria-checked={introOutro} disabled={!assetId} onClick={() => onIntroOutro(!introOutro)}
        className="flex w-full items-start gap-3 rounded-ctl border border-line-2 p-3 text-left hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-60">
        <span className={cx('mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors', introOutro ? 'bg-accent' : 'bg-surface-3')}><span className={cx('h-4 w-4 rounded-full bg-white shadow transition-transform', introOutro && 'translate-x-4')} /></span>
        <span>
          <span className="block text-sm font-medium">Logo intro &amp; outro</span>
          <span className="block text-xs text-fg-2">{assetId ? 'Every new render opens on the logo (1.2 s) and closes on it (1.6 s), on the background colour. The voice starts after the intro.' : 'Upload a logo first.'}</span>
        </span>
      </button>
    </div>
  );
}
