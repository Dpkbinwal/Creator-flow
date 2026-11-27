'use client';
// Media Library building blocks (FR-MED-01/02; prototype VIEWS.media): kind labels and icons, and the
// drag-drop uploader with per-file validation, progress, cancel/retry and the stored SHA-256 checksum.
import { UPLOAD_MAX_BYTES, UPLOAD_MIME } from '@cf/shared';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { getCsrf } from '../lib/api';
import { fmtBytes } from '../lib/content';
import { cx } from './content';
import { Icon, type IconName } from './icons';
import { Button, Select } from './ui';
import { Hash } from './video';

export const KIND_LABEL: Record<string, string> = {
  image: 'Image', clip: 'Clip', audio: 'Audio', motion_html: 'Motion HTML', render: 'Render', upload: 'Upload',
  timings: 'Timings', preview: 'Preview', thumbnail: 'Thumbnail',
};
export const KIND_PLURAL: Record<string, string> = {
  image: 'Images', clip: 'Clips', audio: 'Audio', motion_html: 'Motion HTML', render: 'Renders', upload: 'Uploads',
  thumbnail: 'Thumbnails', preview: 'Previews', timings: 'Timings',
};
export function mediaIcon(kind: string, mime: string): IconName {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return kind === 'render' ? 'film' : 'video';
  if (mime.startsWith('audio/')) return 'wave';
  if (mime === 'text/html') return 'code';
  return kind === 'timings' ? 'clock' : 'layers';
}

const EXT_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4',
};
const ALLOWED = UPLOAD_MIME as readonly string[];
/** The type we send: the browser's, else (empty or an alias like audio/x-m4a) the one its extension means. */
export function uploadMime(f: File) {
  if (ALLOWED.includes(f.type)) return f.type;
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  return EXT_MIME[ext] ?? f.type;
}
export function validateUpload(f: File): string | null {
  const mime = uploadMime(f);
  if (!ALLOWED.includes(mime)) return `${f.type || 'This file type'} is not supported. Use PNG, JPEG or WebP images, MP4 or MOV video, or MP3, WAV or M4A audio.`;
  if (f.size === 0) return 'The file is empty.';
  if (f.size > UPLOAD_MAX_BYTES) return `${fmtBytes(f.size)} is over the ${fmtBytes(UPLOAD_MAX_BYTES)} limit.`;
  return null;
}

type Status = 'invalid' | 'queued' | 'uploading' | 'done' | 'error' | 'cancelled';
interface Item { key: string; file: File; mime: string; status: Status; progress: number; error?: string; result?: { id: string; sha256: string; bytes: number; url: string }; projectId: string }
const PARALLEL = 2;

/**
 * Drag-drop uploader. Files can be dropped on the zone or anywhere on the page, or picked with the button.
 * Each file is validated before anything is sent, then streamed raw to POST /media/uploads with progress
 * (XMLHttpRequest, since fetch has no upload progress), two at a time.
 */
export function Uploader({ projects, onUploaded }: { projects: { id: string; title: string }[]; onUploaded?: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [projectId, setProjectId] = useState('');
  const [over, setOver] = useState(false);
  const [pageDrag, setPageDrag] = useState(false);
  const xhrs = useRef(new Map<string, XMLHttpRequest>());
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const uploaded = useRef(onUploaded);
  uploaded.current = onUploaded;

  const patch = (key: string, p: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)));

  const add = useCallback((files: FileList | File[]) => {
    const next = Array.from(files).map((file): Item => {
      const error = validateUpload(file);
      return { key: `${file.name}:${file.size}:${Math.random().toString(36).slice(2)}`, file, mime: uploadMime(file), status: error ? 'invalid' : 'queued', progress: 0, error: error ?? undefined, projectId };
    });
    if (next.length) setItems((xs) => [...next, ...xs]);
  }, [projectId]);

  // Start queued uploads, PARALLEL at a time.
  useEffect(() => {
    const running = items.filter((x) => x.status === 'uploading').length;
    const queued = items.filter((x) => x.status === 'queued').reverse(); // oldest first
    for (const it of queued.slice(0, Math.max(0, PARALLEL - running))) start(it);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  function start(it: Item) {
    patch(it.key, { status: 'uploading', progress: 0, error: undefined });
    const xhr = new XMLHttpRequest();
    xhrs.current.set(it.key, xhr);
    const qs = new URLSearchParams({ filename: it.file.name.slice(0, 200), ...(it.projectId ? { projectId: it.projectId } : {}) });
    xhr.open('POST', `/api/v1/media/uploads?${qs}`);
    xhr.setRequestHeader('Content-Type', it.mime);
    xhr.setRequestHeader('Accept', 'application/json');
    const csrf = getCsrf();
    if (csrf) xhr.setRequestHeader('X-CSRF-Token', csrf);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) patch(it.key, { progress: e.loaded / e.total }); };
    xhr.onload = () => {
      xhrs.current.delete(it.key);
      let body: { id?: string; sha256?: string; bytes?: number; url?: string; error?: { message?: string } } | null = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && body?.id) {
        patch(it.key, { status: 'done', progress: 1, result: { id: body.id, sha256: body.sha256 ?? '', bytes: body.bytes ?? it.file.size, url: body.url ?? '' } });
        uploaded.current?.();
      } else {
        const msg = xhr.status === 401 ? 'Your session expired. Sign in again, then retry.' : body?.error?.message ?? `Upload failed (${xhr.status || 'no response'}).`;
        patch(it.key, { status: 'error', error: msg });
      }
    };
    xhr.onerror = () => { xhrs.current.delete(it.key); patch(it.key, { status: 'error', error: 'Network error: the upload did not reach the server.' }); };
    xhr.onabort = () => { xhrs.current.delete(it.key); patch(it.key, { status: 'cancelled', error: 'Cancelled.' }); };
    xhr.send(it.file);
  }

  // Abort anything in flight when leaving the page.
  useEffect(() => () => { xhrs.current.forEach((x) => x.abort()); }, []);

  // Drop anywhere on the page (the prototype's "drop files anywhere").
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const enter = (e: DragEvent) => { if (!hasFiles(e)) return; depth++; setPageDrag(true); };
    const leave = (e: DragEvent) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setPageDrag(false); };
    const overFn = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setPageDrag(false);
      setOver(false);
      if (e.dataTransfer?.files.length) add(e.dataTransfer.files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', overFn);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', overFn);
      window.removeEventListener('drop', drop);
    };
  }, [add]);

  const active = items.filter((x) => x.status === 'uploading' || x.status === 'queued').length;
  const finished = items.filter((x) => ['done', 'invalid', 'cancelled'].includes(x.status)).length;

  return (
    <div className="space-y-3">
      <div
        onDragEnter={() => setOver(true)}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        className={cx(
          'relative flex flex-col items-center gap-2 rounded-card border-2 border-dashed px-4 py-6 text-center transition-colors',
          over ? 'border-accent bg-accent-soft' : 'border-line-2 bg-surface',
        )}
      >
        <span className="grid h-10 w-10 place-items-center rounded-full bg-surface-2 text-fg-2"><Icon name="upload" className="h-5 w-5" /></span>
        <p className="font-medium">Drop images, video or audio here</p>
        <p id={hintId} className="text-sm text-fg-3">PNG, JPEG, WebP · MP4, MOV · MP3, WAV, M4A · up to {fmtBytes(UPLOAD_MAX_BYTES)} each · several at once</p>
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          <Button type="button" onClick={() => input.current?.click()} aria-describedby={hintId}><Icon name="upload" className="h-4 w-4" />Choose files</Button>
          <input
            ref={input}
            type="file"
            multiple
            accept={[...ALLOWED, '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.mp3', '.wav', '.m4a'].join(',')}
            className="sr-only"
            tabIndex={-1}
            aria-label="Files to upload"
            onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ''; }}
          />
          <label className="flex items-center gap-2 text-sm text-fg-2">
            <span className="whitespace-nowrap">Link to project</span>
            <Select className="h-9 w-auto max-w-[220px]" value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Link uploads to a project (optional)">
              <option value="">None (optional)</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </Select>
          </label>
        </div>
      </div>

      {items.length > 0 && (
        <div>
          <div className="mb-1.5 flex items-center justify-between text-sm">
            <span className="text-fg-2" aria-live="polite">{active ? `Uploading ${active} file${active > 1 ? 's' : ''}…` : 'Uploads'}</span>
            {finished > 0 && <button type="button" className="text-fg-3 hover:text-fg" onClick={() => setItems((xs) => xs.filter((x) => !['done', 'invalid', 'cancelled'].includes(x.status)))}>Clear finished</button>}
          </div>
          <ul aria-label="Uploads" className="divide-y divide-line rounded-card border border-line bg-surface">
            {items.map((x) => (
              <li key={x.key} className="flex items-center gap-3 px-3 py-2.5">
                <span className={cx('grid h-8 w-8 shrink-0 place-items-center rounded-ctl', x.status === 'done' ? 'bg-ok-soft text-ok' : x.status === 'invalid' || x.status === 'error' ? 'bg-bad-soft text-bad' : 'bg-surface-2 text-fg-2')}>
                  <Icon name={x.status === 'done' ? 'check' : x.status === 'invalid' || x.status === 'error' ? 'alert' : mediaIcon('upload', x.mime)} className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-baseline gap-2 text-sm">
                    <span className="truncate font-medium" title={x.file.name}>{x.file.name}</span>
                    <span className="shrink-0 font-mono text-xs text-fg-3">{fmtBytes(x.file.size)}</span>
                  </p>
                  {x.status === 'uploading' || x.status === 'queued' ? (
                    <div className="mt-1 flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-label={`Uploading ${x.file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(x.progress * 100)}>
                        <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.round(x.progress * 100)}%` }} />
                      </div>
                      <span className="w-10 text-right font-mono text-xs text-fg-3">{x.status === 'queued' ? 'Queued' : `${Math.round(x.progress * 100)}%`}</span>
                    </div>
                  ) : x.status === 'done' && x.result ? (
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-ok">Uploaded <span className="text-fg-3"><Hash value={x.result.sha256} /></span></p>
                  ) : (
                    <p className={cx('mt-0.5 text-xs', x.status === 'cancelled' ? 'text-fg-3' : 'text-bad')} role={x.status === 'cancelled' ? undefined : 'alert'}>{x.error}</p>
                  )}
                </div>
                {x.status === 'uploading' && <Button variant="ghost" className="h-8 px-2 text-sm" onClick={() => xhrs.current.get(x.key)?.abort()} aria-label={`Cancel ${x.file.name}`}>Cancel</Button>}
                {(x.status === 'error' || x.status === 'cancelled') && <Button variant="secondary" className="h-8 px-2.5 text-sm" onClick={() => patch(x.key, { status: 'queued', progress: 0 })} aria-label={`Retry ${x.file.name}`}><Icon name="retry" className="h-3.5 w-3.5" />Retry</Button>}
                {['done', 'invalid', 'cancelled', 'error'].includes(x.status) && (
                  <button type="button" onClick={() => setItems((xs) => xs.filter((y) => y.key !== x.key))} aria-label={`Remove ${x.file.name} from the list`} className="rounded p-1 text-fg-3 hover:bg-surface-2 hover:text-fg"><Icon name="x" className="h-4 w-4" /></button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {pageDrag && (
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-black/30 p-6" aria-hidden>
          <div className="rounded-card border-2 border-dashed border-accent bg-surface px-8 py-6 text-center">
            <Icon name="upload" className="mx-auto h-6 w-6 text-accent" />
            <p className="mt-2 font-medium">Drop to add to the library</p>
          </div>
        </div>
      )}
    </div>
  );
}
