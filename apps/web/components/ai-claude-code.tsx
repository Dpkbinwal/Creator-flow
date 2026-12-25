'use client';
// AI models → Claude Code: the switch that sends writing, Motion scenes and pictures to the `claude` CLI signed in on this
// computer (the person's own Claude subscription, no API key). Off by default; the rest of each job's list stays as the
// fallback, so a usage limit or a sign-in problem never stops a run.
import { CLAUDE_CODE_MODEL_LABEL, CLAUDE_CODE_MODELS, type AiRoutesView, type ClaudeCodeModel } from '@cf/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { cx } from './ai';
import { PROVIDERS_KEY } from './ai-providers';
import { Icon } from './icons';
import { Badge, Card, ErrorBanner, Select } from './ui';
import { api } from '../lib/api';

export function ClaudeCodeCard({ routes, isAdmin, routesKey }: { routes: AiRoutesView; isAdmin: boolean; routesKey: readonly unknown[] }) {
  const qc = useQueryClient();
  const cc = routes.claudeCode;
  const on = !!cc.model;
  // The model to use when it is switched on again (keeps the last choice while off).
  const [pick, setPick] = useState<ClaudeCodeModel>(cc.model ?? 'sonnet');
  const save = useMutation({
    mutationFn: async (model: ClaudeCodeModel | null) => (await api<AiRoutesView>('/ai/claude-code', { method: 'PUT', body: { model } })).data,
    onSuccess: (d) => {
      qc.setQueryData(routesKey, d);
      void qc.invalidateQueries({ queryKey: PROVIDERS_KEY });
    },
  });
  const canTurnOn = !cc.blocked;
  const disabled = !isAdmin || save.isPending || (!on && !canTurnOn);

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start gap-3">
        <span className={cx('grid h-9 w-9 shrink-0 place-items-center rounded-ctl', on ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-fg-2')}><Icon name="code" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold">Use Claude Code on this laptop</h3>
            {on ? <Badge tone="ok">On · {cc.model}</Badge> : <Badge>Off</Badge>}
          </div>
          <p className="mt-1 max-w-3xl text-sm text-fg-2">
            Writing (stories, scripts, storyboards, rewrites), Motion scenes and pictures go to the Claude Code app signed in on this computer.
            It uses your own Claude subscription, not an API key. Pictures are drawn as illustrations. Voices, captions and hero clips are not affected.
          </p>
        </div>
        <button
          type="button" role="switch" aria-checked={on} aria-label="Use Claude Code on this laptop" disabled={disabled}
          onClick={() => save.mutate(on ? null : pick)}
          className={cx('mt-1 flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50', on ? 'bg-accent' : 'bg-line-2')}
        >
          <span className={cx('h-5 w-5 rounded-full shadow-sm transition-transform', on && 'translate-x-5')} style={{ background: 'var(--surface-base)' }} />
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <span className="flex items-center gap-1.5">
          <span className={cx('h-2 w-2 rounded-full', cc.installed ? 'bg-ok' : 'bg-warn')} aria-hidden />
          {cc.installed ? <>Found on this computer{cc.version && <span className="font-mono text-fg-3"> · {cc.version}</span>}</> : 'Not found on this computer'}
        </span>
        <label className="flex items-center gap-2">
          <span className="text-fg-2">Model</span>
          <Select
            aria-label="Claude Code model" className="h-8 text-sm sm:!w-80" value={cc.model ?? pick} disabled={!isAdmin || save.isPending}
            onChange={(e) => { const m = e.target.value as ClaudeCodeModel; setPick(m); if (on) save.mutate(m); }}
          >
            {CLAUDE_CODE_MODELS.map((m) => <option key={m} value={m}>{CLAUDE_CODE_MODEL_LABEL[m]}</option>)}
          </Select>
        </label>
        {save.isPending && <span className="text-fg-3" role="status">Saving…</span>}
      </div>

      {cc.blocked && <p className="mt-3 rounded-ctl border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-fg" role="note">{cc.blocked}</p>}
      <div className="mt-3"><ErrorBanner error={save.error} /></div>

      <ul className="mt-3 space-y-1 text-sm text-fg-2">
        <li className="flex gap-2"><Icon name="info" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-3" />Counts against your subscription&apos;s usage limits: one chapter is roughly 20 to 40 requests. When a limit is hit, the next provider in each job&apos;s list takes over.</li>
        <li className="flex gap-2"><Icon name="lock" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-3" />Only for this computer, where you are signed in. It is never used in production or for anyone else.</li>
        {routes.simulation && <li className="flex gap-2"><Icon name="flask" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-3" />Works in simulation mode too: while it is on, these jobs make real requests.</li>}
      </ul>
    </Card>
  );
}
