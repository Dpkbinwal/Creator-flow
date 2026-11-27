'use client';
// UAT feedback on a finished video (test strategy §8): the four questions every pilot answers per video. One answer
// per person; answering again replaces it. The Launch page sums them up for the go-live decision.
import { useEffect, useState } from 'react';
import { ApiError } from '../lib/api';
import { useSaveUat, useUatFeedback } from '../lib/launch';
import { useMe } from '../lib/session';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Input, Textarea } from './ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

function YesNo({ name, label, value, onChange, allowNa }: { name: string; label: string; value: boolean | null; onChange: (v: boolean | null) => void; allowNa?: string }) {
  const opts: [string, boolean | null][] = [['Yes', true], ['No', false], ...(allowNa ? [[allowNa, null] as [string, null]] : [])];
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-sm font-medium text-fg-2">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {opts.map(([t, v]) => (
          <label key={t} className={cx('inline-flex h-8 cursor-pointer items-center gap-2 rounded-ctl border px-3 text-sm', value === v ? 'border-accent bg-accent-soft text-fg' : 'border-line-2 text-fg-2 hover:bg-surface-2')}>
            <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} className="accent-[var(--accent)]" />{t}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function UatFeedbackCard({ projectId }: { projectId: string }) {
  const { data: me } = useMe();
  const list = useUatFeedback(projectId);
  const save = useSaveUat(projectId);
  const mine = list.data?.find((f) => f.userId === me?.id) ?? null;
  const others = (list.data ?? []).filter((f) => f.userId !== me?.id);
  const [usable, setUsable] = useState<boolean | null>(null);
  const [minutes, setMinutes] = useState('');
  const [clear, setClear] = useState<boolean | null>(null);
  const [hadErrors, setHadErrors] = useState<boolean | null>(null);
  const [errors, setErrors] = useState('');
  const [notes, setNotes] = useState('');
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!mine) return;
    setUsable(mine.usable); setMinutes(String(mine.minutes)); setClear(mine.approvalClear); setHadErrors(mine.hadErrors); setErrors(mine.errors ?? ''); setNotes(mine.notes ?? '');
  }, [mine]);

  const showForm = !mine || editing;
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const m = Number(minutes);
    if (usable === null || hadErrors === null) return setProblem('Answer “usable without edits” and “any errors”.');
    if (!Number.isInteger(m) || m < 1 || m > 600) return setProblem('Minutes: a whole number from 1 to 600.');
    if (hadErrors && errors.trim().length < 5) return setProblem('Describe the error: what happened and where.');
    setProblem(null);
    save.mutate({ usable, minutes: m, approvalClear: clear, hadErrors, ...(hadErrors ? { errors: errors.trim() } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}) }, { onSuccess: () => setEditing(false) });
  }
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};

  return (
    <Card data-testid="uat-feedback" data-state={!list.data || !me ? 'loading' : mine && !editing ? 'answered' : 'form'}>
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
        <div>
          <h2 className="flex items-center gap-2 font-medium"><Icon name="message" className="h-4 w-4 text-fg-3" />UAT feedback</h2>
          <p className="text-sm text-fg-3">Beta: four quick questions about this video. They decide the go-live.</p>
        </div>
        {mine && !editing && <Badge tone="ok">You answered</Badge>}
      </div>
      <div className="space-y-4 px-4 py-4 sm:px-5">
        {/* Wait for earlier answers: otherwise an empty form flashes and then turns into "You answered". */}
        {!list.data || !me ? (
          list.error ? <ErrorBanner error={list.error} /> : <div aria-busy="true" aria-label="Loading feedback" className="h-24 animate-pulse rounded-ctl bg-surface-2" />
        ) : showForm ? (
          <form onSubmit={submit} className="space-y-4" noValidate>
            <div className="grid gap-4 sm:grid-cols-2">
              <YesNo name={`uat-usable-${projectId}`} label="Usable without edits?" value={usable} onChange={(v) => setUsable(v)} />
              <div>
                <label htmlFor={`uat-min-${projectId}`} className="mb-1.5 block text-sm font-medium text-fg-2">Minutes it took you</label>
                <Input id={`uat-min-${projectId}`} type="number" inputMode="numeric" min={1} max={600} value={minutes} onChange={(e) => setMinutes(e.target.value)} className="h-8 w-28" />
              </div>
              <YesNo name={`uat-clear-${projectId}`} label="Was the client approval clear?" value={clear} onChange={setClear} allowNa="No review yet" />
              <YesNo name={`uat-err-${projectId}`} label="Any errors?" value={hadErrors} onChange={(v) => setHadErrors(v)} />
            </div>
            {hadErrors && (
              <div>
                <label htmlFor={`uat-errors-${projectId}`} className="mb-1.5 block text-sm font-medium text-fg-2">What went wrong?</label>
                <Textarea id={`uat-errors-${projectId}`} rows={2} value={errors} onChange={(e) => setErrors(e.target.value)} placeholder="What happened, on which screen or step" />
                {fe.errors && <p className="mt-1 text-sm text-bad">{fe.errors}</p>}
              </div>
            )}
            <div>
              <label htmlFor={`uat-notes-${projectId}`} className="mb-1.5 block text-sm font-medium text-fg-2">Anything else? (optional)</label>
              <Textarea id={`uat-notes-${projectId}`} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
            {problem && <p role="alert" className="text-sm text-bad">{problem}</p>}
            {save.error && <ErrorBanner error={save.error} />}
            <div className="flex gap-2">
              <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : mine ? 'Update answer' : 'Send feedback'}</Button>
              {mine && <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>}
            </div>
          </form>
        ) : mine && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
            <span>Usable without edits: <b className="font-medium">{mine.usable ? 'Yes' : 'No'}</b></span>
            <span>{mine.minutes} min</span>
            <span>Approval clear: <b className="font-medium">{mine.approvalClear === null ? '—' : mine.approvalClear ? 'Yes' : 'No'}</b></span>
            <span>Errors: <b className={cx('font-medium', mine.hadErrors && 'text-bad')}>{mine.hadErrors ? 'Yes' : 'No'}</b></span>
            <Button variant="secondary" className="ml-auto h-8 text-sm" onClick={() => setEditing(true)}>Change</Button>
          </div>
        )}
        {others.length > 0 && (
          <div className="border-t border-line pt-3">
            <p className="mb-2 text-xs font-medium text-fg-3">From others</p>
            <ul className="space-y-2 text-sm">
              {others.map((f) => (
                <li key={f.id} className="flex flex-wrap gap-x-3 gap-y-0.5">
                  <span className="font-medium">{f.userName}</span>
                  <span className="text-fg-2">{f.usable ? 'Usable' : 'Needed edits'} · {f.minutes} min{f.version ? ` · v${f.version}` : ''}</span>
                  {f.hadErrors && f.errors && <span className="w-full text-bad">{f.errors}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}
