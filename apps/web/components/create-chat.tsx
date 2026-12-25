'use client';
// Create chat (docs/38 §3.1; prototype CreateChat): ask for a video in plain words, approve a plan, watch it being
// made from the run's live events, then change it by chat. Every change that spends shows a confirm card first.
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentCard, AgentConversationView, AgentMessageView, AgentOperation, AgentPlan, AgentRunView } from '@cf/shared';
import { SendForReviewButton } from './approval';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Select, Skeleton, Textarea } from './ui';
import { api, type Page, type Project } from '../lib/api';
import {
  agentKeys, credits, EDIT_CHIPS, EXAMPLE_PROMPTS, fmtSeconds, useAgentConversation, useAgentConversations, useCancelChange, useConfirmChange, useMakeIt, useSendMessage,
  useStartConversation,
} from '../lib/agent';
import { useLive } from '../lib/live';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const PHASE_LABEL: Record<AgentConversationView['phase'], { label: string; tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'accent' }> = {
  planning: { label: 'Planning', tone: 'info' }, planned: { label: 'Plan ready', tone: 'accent' }, making: { label: 'Making', tone: 'info' },
  ready: { label: 'Ready', tone: 'ok' }, needs_attention: { label: 'Needs you', tone: 'warn' }, failed: { label: 'Failed', tone: 'bad' },
};

// ───────────────────────── shared bits ─────────────────────────

function AgentAvatar() {
  return (
    <span aria-hidden className="grid h-8 w-8 flex-none place-items-center rounded-[10px] bg-accent-soft text-accent">
      <Icon name="spark" className="h-4 w-4" />
    </span>
  );
}

function UserBubble({ text }: { text: string }) {
  return <div className="max-w-[85%] self-end whitespace-pre-wrap break-words rounded-[16px_16px_4px_16px] bg-ink px-4 py-3 text-base leading-relaxed text-ink-fg sm:max-w-[78%]">{text}</div>;
}

function AssistantRow({ children, avatar = true }: { children: React.ReactNode; avatar?: boolean }) {
  return (
    <div className="flex items-start gap-3">
      {avatar ? <AgentAvatar /> : <span aria-hidden className="w-8 flex-none" />}
      <div className="flex min-w-0 flex-1 flex-col gap-3">{children}</div>
    </div>
  );
}

function Typing({ label }: { label: string }) {
  return (
    <AssistantRow>
      <p role="status" className="flex items-center gap-2 text-base text-fg-2">
        <span className="inline-flex gap-1" aria-hidden>
          {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" style={{ animationDelay: `${i * 150}ms` }} />)}
        </span>
        {label}
      </p>
    </AssistantRow>
  );
}

function GuardRails() {
  return (
    <Card className="flex flex-col gap-2.5 p-5">
      <h2 className="text-md font-semibold">Guard rails</h2>
      <ul className="list-disc space-y-1 pl-4 text-sm leading-relaxed text-fg-2">
        <li>A confirm card with the cost before anything spends credits</li>
        <li>The agent acts with your role: an editor&apos;s agent can&apos;t change budgets, accounts or the team</li>
        <li>Every change goes in the audit log</li>
        <li>The regeneration limit stops runaway loops</li>
        <li>Nothing is published or sent to a client without you</li>
      </ul>
      <p className="text-xs text-fg-3">1 credit = US$0.05 of AI spend.</p>
    </Card>
  );
}

// ───────────────────────── /create: start a conversation ─────────────────────────

export function CreateHome() {
  const router = useRouter();
  const start = useStartConversation();
  const recent = useAgentConversations();
  const projects = useQuery({ queryKey: ['projects', 'create-chat'], queryFn: async () => (await api<Page<Project>>('/projects?limit=100')).data });
  const [prompt, setPrompt] = useState('');
  const [projectId, setProjectId] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const live = (projects.data?.items ?? []).filter((p) => p.status !== 'archived');

  async function submit(text = prompt) {
    const t = text.trim();
    if (t.length < 3 || start.isPending) return;
    const c = await start.mutateAsync({ prompt: t, ...(projectId ? { projectId } : {}) }).catch(() => null);
    if (c) router.push(`/create/${c.id}`);
  }

  return (
    <div className="flex flex-wrap items-start gap-6">
      <section aria-label="New video" className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
        <Card className="flex flex-col gap-4 p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <AgentAvatar />
            <div className="min-w-0">
              <h2 className="text-md font-semibold">What should we make?</h2>
              <p className="text-base text-fg-2">Say the topic, length, look, voice and platform in your own words. You get a plan with the cost first.</p>
            </div>
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="flex flex-col gap-3">
            <label htmlFor="create-prompt" className="sr-only">Describe the video</label>
            <Textarea
              id="create-prompt" ref={box} rows={4} maxLength={2000} value={prompt} onChange={(e) => setPrompt(e.target.value)}
              placeholder="A 30-second reel on 3 AI tools every café should use. Claymation look, friendly English voice, for Instagram."
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); } }}
              className="min-h-[112px] text-md"
            />
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex min-w-[200px] flex-1 flex-col gap-1">
                <label htmlFor="create-project" className="text-xs text-fg-3">Where it goes</label>
                <Select id="create-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="h-11">
                  <option value="">Inbox, or the client I name</option>
                  {live.map((p) => <option key={p.id} value={p.id}>{p.client?.name ? `${p.client.name} · ` : ''}{p.title}</option>)}
                </Select>
              </div>
              <Button type="submit" className="h-11 px-5" disabled={prompt.trim().length < 3 || start.isPending}>
                <Icon name="spark" className="h-4 w-4" />{start.isPending ? 'Starting…' : 'Plan it'}
              </Button>
            </div>
            <ErrorBanner error={start.error} />
          </form>
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-fg-3">Try one</p>
            <div className="flex flex-wrap gap-2">
              {EXAMPLE_PROMPTS.map((p) => (
                <button key={p} type="button" onClick={() => { setPrompt(p); box.current?.focus(); }}
                  className="min-h-10 max-w-full rounded-full border border-line-2 bg-surface px-3.5 py-2 text-left text-sm text-fg hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                  {p}
                </button>
              ))}
            </div>
          </div>
        </Card>
        <p className="text-sm text-fg-3">Nothing is spent until you press <strong className="text-fg-2">Make it</strong> on the plan. Writing the plan uses a tiny amount of AI.</p>
      </section>

      <aside className="flex min-w-0 flex-[1_1_300px] flex-col gap-4">
        <Card className="flex flex-col gap-3 p-5">
          <h2 className="text-md font-semibold">Your conversations</h2>
          {recent.isLoading ? <Skeleton className="h-20" /> : !recent.data?.length ? (
            <p className="text-sm text-fg-3">Your first conversation appears here.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {recent.data.slice(0, 12).map((c) => (
                <li key={c.id}>
                  <Link href={`/create/${c.id}`} className="flex items-center justify-between gap-3 rounded-ctl px-3 py-2.5 hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                    <span className="min-w-0 truncate text-base">{c.title}</span>
                    <span className="flex flex-none items-center gap-2">
                      {c.versions > 0 && <span className="font-mono text-xs text-fg-3">v{c.versions}</span>}
                      <Badge tone={PHASE_LABEL[c.phase].tone}>{PHASE_LABEL[c.phase].label}</Badge>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <GuardRails />
      </aside>
    </div>
  );
}

// ───────────────────────── /create/[id]: the conversation ─────────────────────────

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-fg-3">{label}</div>
      <div className="break-words text-base font-semibold">{value}</div>
    </div>
  );
}

function PlanCard({ plan, active, onMake, onChange, making }: { plan: AgentPlan; active: boolean; onMake: () => void; onChange: () => void; making: boolean }) {
  return (
    <div className={cx('overflow-hidden rounded-[14px] border', active ? 'border-line-2' : 'border-line opacity-80')}>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-3.5 bg-surface-2 px-4 py-4 sm:px-5">
        <Fact label="Length" value={`${plan.lengthSeconds} s · 9:16`} />
        <Fact label="Look" value={plan.look} />
        <Fact label="Voice" value={plan.voiceLabel} />
        <Fact label="Cost" value={<>{credits(plan.estimate.credits)} · ≈ {plan.estimate.minutes} min</>} />
      </div>
      <ol className="list-decimal space-y-1.5 py-3.5 pl-9 pr-4 text-base leading-relaxed sm:pr-5">
        {plan.lines.map((l, i) => (
          <li key={i}>
            <span className="text-fg-3">{i === 0 ? 'Hook: ' : i === plan.lines.length - 1 ? 'Call to action: ' : ''}</span>{l.text}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-4 py-2.5 text-xs text-fg-3 sm:px-5">
        <span>Goes to: <strong className="font-medium text-fg-2">{plan.target.kind === 'inbox' ? 'Inbox' : `${plan.target.clientName} · ${plan.target.projectTitle}`}</strong></span>
        {plan.platforms.length > 0 && <span>For: {plan.platforms.map((p) => p[0]!.toUpperCase() + p.slice(1)).join(', ')}</span>}
        <span>Plan v{plan.version}</span>
        {plan.estimate.simulated && <span>Simulated AI prices</span>}
      </div>
      {active && (
        <div className="flex flex-wrap gap-2.5 px-4 pb-4 sm:px-5">
          <Button className="h-11 px-5" onClick={onMake} disabled={making}><Icon name="play" className="h-3.5 w-3.5" />{making ? 'Starting…' : 'Make it'}</Button>
          <Button variant="secondary" className="h-11" onClick={onChange} disabled={making}>Change the plan</Button>
        </div>
      )}
    </div>
  );
}

const OP_TONE: Record<AgentOperation['status'], { label: string; tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'accent' }> = {
  proposed: { label: 'Waiting for you', tone: 'accent' }, running: { label: 'Starting', tone: 'info' }, done: { label: 'Started', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
};

function ConfirmCard({ op, version, busy, canAct, onConfirm, onCancel }: { op: AgentOperation; version: string | null; busy: boolean; canAct: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="flex flex-col gap-2.5 rounded-[14px] border border-line-2 px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-base">{version ? `${version} · ` : ''}{op.label}{op.sceneNo ? ` · scene ${op.sceneNo}` : ''}</strong>
        <span className="flex items-center gap-2">
          <span className="font-mono text-sm text-fg-3">{credits(op.credits)}</span>
          <Badge tone={OP_TONE[op.status].tone}>{OP_TONE[op.status].label}</Badge>
        </span>
      </div>
      <p className="text-base leading-relaxed text-fg-2">{op.touches}</p>
      {op.guidance && op.op !== 'new_video' && <p className="text-sm text-fg-3">Note for the AI: “{op.guidance}”</p>}
      {op.error && <p role="alert" className="text-sm text-bad">{op.error}</p>}
      {op.conversationId && <Link href={`/create/${op.conversationId}`} className="text-sm font-medium text-accent hover:underline">Open the new plan →</Link>}
      {op.status === 'proposed' && canAct && (
        <div className="flex flex-wrap gap-2">
          <Button className="h-11" onClick={onConfirm} disabled={busy}>
            <Icon name="check" className="h-4 w-4" />{op.credits ? `Confirm · ${credits(op.credits)}` : 'Confirm'}
          </Button>
          <Button variant="ghost" className="h-11" onClick={onCancel} disabled={busy}>Not now</Button>
        </div>
      )}
    </div>
  );
}

function NoticeCard({ card }: { card: Extract<AgentCard, { type: 'notice' }> }) {
  return (
    <div className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 rounded-ctl px-3 py-2 text-sm', card.tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-info-soft text-info')}>
      <Icon name={card.tone === 'warn' ? 'alert' : 'info'} className="h-4 w-4 flex-none" />
      <span className="min-w-0 flex-1">{card.text}</span>
      {card.href && <Link href={card.href} className="font-medium underline">{card.linkLabel ?? 'Open'}</Link>}
    </div>
  );
}

type Chip = { key: string; label: string; status: 'done' | 'current' | 'todo' | 'failed' };
function chipsOf(run: AgentRunView): Chip[] {
  const by = Object.fromEntries(run.steps.map((s) => [s.node, s.status]));
  const st = (s: string | undefined): Chip['status'] => (!s ? 'todo' : ['succeeded', 'skipped'].includes(s) ? 'done' : s === 'failed' ? 'failed' : ['running', 'queued', 'failed_retryable', 'waiting_gate'].includes(s) ? 'current' : 'todo');
  const scenes = by.video ?? by.image;
  const sceneStatus = st(by.image) === 'failed' || st(by.video) === 'failed' ? 'failed' : [by.image, by.video].filter(Boolean).every((s) => st(s) === 'done') ? 'done' : [by.image, by.video].some((s) => st(s) === 'current') ? 'current' : 'todo';
  const out: Chip[] = [{ key: 'script', label: 'Script', status: 'done' }];
  if (by.story) out.push({ key: 'story', label: 'Storyboard', status: st(by.story) });
  if (by.voice) out.push({ key: 'voice', label: 'Voice', status: st(by.voice) });
  if (scenes) out.push({ key: 'scenes', label: run.scenes.total ? `Scenes ${run.scenes.done} of ${run.scenes.total}` : 'Scenes', status: sceneStatus });
  if (by.edit) out.push({ key: 'edit', label: 'Render', status: st(by.edit) });
  if (by.qc) out.push({ key: 'qc', label: 'Quality check', status: st(by.qc) });
  return out;
}

function ProgressCard({ c }: { c: AgentConversationView }) {
  const run = c.run!;
  const chips = chipsOf(run);
  const ready = c.phase === 'ready';
  const done = ready ? chips.length : chips.filter((x) => x.status === 'done').length;
  const pct = Math.round((done / chips.length) * 100);
  const current = chips.find((x) => x.status === 'current' || x.status === 'failed');
  const label = ready ? 'Finished' : c.phase === 'needs_attention' ? 'Waiting for you' : `Making: ${current?.label ?? 'starting'}`;
  return (
    <div className="flex flex-col gap-2.5 rounded-[14px] border border-line px-4 py-4 sm:px-5">
      <div className="flex justify-between gap-3 text-sm"><strong>{label}</strong><span className="font-mono text-fg-3">{pct}%</span></div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <div className="h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
      </div>
      <ul className="flex flex-wrap gap-2" aria-label="Steps">
        {chips.map((x) => (
          <li key={x.key} className={cx('rounded-full px-2.5 py-1 text-xs',
            x.status === 'done' || ready ? 'bg-ok-soft text-ok' : x.status === 'current' ? 'bg-accent-soft font-semibold text-accent' : x.status === 'failed' ? 'bg-bad-soft text-bad' : 'bg-surface-2 text-fg-3')}>
            <span className="sr-only">{x.status === 'done' || ready ? 'Done: ' : x.status === 'current' ? 'Now: ' : x.status === 'failed' ? 'Failed: ' : 'Next: '}</span>{x.label}
          </li>
        ))}
      </ul>
      {c.phase === 'needs_attention' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-ctl bg-warn-soft px-3 py-2 text-sm text-warn">
          <Icon name="alert" className="h-4 w-4 flex-none" />
          <span className="min-w-0 flex-1">{run.error ?? (run.status === 'cancelled' ? 'The run was stopped.' : run.gateReason ? `The run is waiting: ${run.gateReason.replace(/_/g, ' ')}.` : 'The run needs a decision.')}</span>
          <Link href={`/runs/${run.id}`} className="font-medium underline">Open the run</Link>
        </div>
      )}
    </div>
  );
}

/** Signed URLs change on every refetch; keep the first one per cut so the player does not reload mid-playback. */
function useStable<T>(key: string, value: T): T {
  const ref = useRef<{ key: string; value: T } | null>(null);
  if (!ref.current || ref.current.key !== key) ref.current = { key, value };
  return ref.current.value;
}

function FinishedCard({ c }: { c: AgentConversationView }) {
  const f = useStable(c.final!.mediaVersionId, c.final!);
  const current = c.versions[c.versions.length - 1];
  const label = [...c.versions].reverse().find((v) => v.status === 'ready')?.label ?? current?.label ?? 'v1';
  const qc = f.qcStatus === 'pass' ? 'passed the quality check' : f.qcStatus === 'warn' ? 'passed the quality check with warnings' : f.qcStatus === 'overridden' ? 'quality check overridden' : `quality check: ${f.qcStatus}`;
  return (
    <div className="flex flex-wrap items-start gap-5">
      <div className="w-[180px] max-w-full flex-none overflow-hidden rounded-[14px] bg-black">
        {/* Captions are burned into the render, so the player needs no caption track. */}
        <video key={f.mediaVersionId} src={f.url} poster={f.thumbUrl ?? undefined} controls playsInline preload="metadata" className="aspect-[9/16] w-full object-cover" aria-label={`${c.title}, ${label}`} />
      </div>
      <div className="flex min-w-[220px] flex-1 flex-col gap-3">
        <p className="text-base leading-relaxed"><strong>{label} is ready.</strong> {fmtSeconds(f.durationMs)}, {qc}. Cost so far: {credits(c.spentCredits)}.</p>
        <div className="flex flex-wrap gap-2">
          <SendForReviewButton versionId={f.mediaVersionId} version={f.version} title={c.title} projectId={c.project?.id} className="h-11" />
          {c.project && c.videoId && (
            <Link href={`/projects/${c.project.id}/videos/${c.videoId}`} className="inline-flex h-11 items-center justify-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium text-fg hover:bg-surface-2">
              <Icon name="calendar" className="h-4 w-4" />Schedule
            </Link>
          )}
          <a href={f.downloadUrl} download className="inline-flex h-11 items-center justify-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium text-fg hover:bg-surface-2">
            <Icon name="download" className="h-4 w-4" />Download MP4
          </a>
        </div>
        <p className="text-xs text-fg-3">Scheduling opens the video page: a video goes out only after it is approved.</p>
      </div>
    </div>
  );
}

function Message({ m, c, latestPlanId, onMake, onChangePlan, making, onConfirm, onCancel, busyOp }: {
  m: AgentMessageView; c: AgentConversationView; latestPlanId: string | null; onMake: () => void; onChangePlan: () => void; making: boolean;
  onConfirm: (id: string) => void; onCancel: (id: string) => void; busyOp: boolean;
}) {
  if (m.role === 'user') return <UserBubble text={m.text} />;
  return (
    <AssistantRow>
      <p className="whitespace-pre-wrap text-base leading-relaxed">
        {m.versionLabel && !m.cards.some((x) => x.type === 'confirm') && <span className="mr-2 font-mono text-sm text-fg-3">{m.versionLabel}</span>}
        {m.text}
      </p>
      {m.cards.map((card, i) => card.type === 'plan' ? (
        <PlanCard key={i} plan={card.plan} active={m.id === latestPlanId && c.phase === 'planned' && c.mine} onMake={onMake} onChange={onChangePlan} making={making} />
      ) : card.type === 'confirm' ? (
        <ConfirmCard key={i} op={card.operation} version={m.versionLabel} busy={busyOp || !!c.pending || c.phase === 'making'} canAct={c.mine} onConfirm={() => onConfirm(m.id)} onCancel={() => onCancel(m.id)} />
      ) : <NoticeCard key={i} card={card} />)}
    </AssistantRow>
  );
}

export function Conversation({ id }: { id: string }) {
  const q = useAgentConversation(id);
  const c = q.data;
  const make = useMakeIt(id);
  const send = useSendMessage(id);
  const confirm = useConfirmChange(id);
  const cancel = useCancelChange(id);
  const [draft, setDraft] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useLive(c?.run ? `run:${c.run.id}` : null, [[...agentKeys.one(id)]]);

  const latestPlanId = useMemo(() => [...(c?.messages ?? [])].reverse().find((m) => m.cards.some((x) => x.type === 'plan'))?.id ?? null, [c?.messages]);
  const count = c?.messages.length ?? 0;
  useEffect(() => { end.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'end' }); }, [count, c?.pending, c?.phase]);

  if (q.isLoading) return <div className="flex flex-col gap-4"><Skeleton className="h-24" /><Skeleton className="h-64" /></div>;
  if (q.error || !c) return <ErrorBanner error={q.error ?? new Error('Conversation not found.')} />;

  const used = new Set(c.messages.filter((m) => m.role === 'user').map((m) => m.text.trim().toLowerCase()));
  const chips = c.phase === 'ready' && !c.pending ? EDIT_CHIPS.filter((x) => !used.has(x.toLowerCase())) : [];
  const busy = !!c.pending || send.isPending;
  const canType = c.mine && c.phase !== 'planning' && !busy;
  const placeholder = c.phase === 'planned' ? 'Change the plan, e.g. "make it 20 seconds" or "a British male voice"…'
    : c.phase === 'making' ? 'Making the video… you can ask for changes when it is ready'
    : c.phase === 'planning' ? 'Writing the plan…' : 'Ask for a change, or a new video…';
  const typing = c.pending === 'plan' || c.phase === 'planning' ? (c.plan ? 'Updating the plan…' : 'Writing the plan…') : c.pending === 'reply' ? 'Working out the smallest change…' : c.pending === 'execute' ? 'Starting it…' : null;
  const err = make.error ?? send.error ?? confirm.error ?? cancel.error;

  async function submit(text = draft) {
    const t = text.trim();
    if (!t || !canType) return;
    setDraft('');
    await send.mutateAsync(t).catch(() => setDraft(t));
  }

  return (
    <div className="flex flex-wrap items-start gap-6">
      <section aria-label="Conversation" className="flex min-w-0 flex-[999_1_560px] flex-col rounded-card border border-line bg-surface">
        <div role="log" aria-live="polite" aria-relevant="additions" className="flex flex-col gap-[18px] p-4 sm:p-6">
          {c.messages.map((m) => (
            <Message key={m.id} m={m} c={c} latestPlanId={latestPlanId} making={make.isPending}
              onMake={() => make.mutate()} onChangePlan={() => { input.current?.focus(); }}
              onConfirm={(mid) => confirm.mutate(mid)} onCancel={(mid) => cancel.mutate(mid)} busyOp={confirm.isPending || cancel.isPending} />
          ))}
          {typing && <Typing label={typing} />}
          {c.run && (c.phase === 'making' || c.phase === 'needs_attention' || c.phase === 'ready') && <AssistantRow avatar={false}><ProgressCard c={c} /></AssistantRow>}
          {c.phase === 'ready' && c.final && <AssistantRow avatar={false}><FinishedCard c={c} /></AssistantRow>}
          {c.phase === 'failed' && <AssistantRow avatar={false}><NoticeCard card={{ type: 'notice', tone: 'warn', text: c.error ?? 'Something went wrong. Send a message to try again.' }} /></AssistantRow>}
          <div ref={end} />
        </div>
        <div className="flex flex-col gap-3 border-t border-line px-4 py-4 sm:px-6">
          {err && <ErrorBanner error={err} />}
          {chips.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Suggested edits">
              {chips.map((x) => (
                <button key={x} type="button" onClick={() => void submit(x)} disabled={!canType}
                  className="min-h-10 rounded-full border border-line-2 bg-surface px-3.5 text-sm text-fg hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50">
                  {x}
                </button>
              ))}
            </div>
          )}
          {c.mine ? (
            <form className="flex gap-2.5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
              <label htmlFor="agent-ask" className="sr-only">{c.phase === 'planned' ? 'Change the plan' : 'Ask for a change'}</label>
              <input
                id="agent-ask" ref={input} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={1000} placeholder={placeholder} disabled={!canType}
                className="h-11 min-w-0 flex-1 rounded-ctl border border-line-2 bg-surface px-3.5 text-base text-fg placeholder:text-fg-3 focus:border-accent focus:outline-none disabled:opacity-60"
              />
              <Button type="submit" className="h-11 px-5" disabled={!canType || !draft.trim()}>Send</Button>
            </form>
          ) : (
            <p className="text-sm text-fg-3">You are viewing a teammate&apos;s conversation. Only they can change it.</p>
          )}
        </div>
      </section>

      <aside className="flex min-w-0 flex-[1_1_300px] flex-col gap-4">
        <Card className="flex flex-col gap-3 p-5">
          <h2 className="text-md font-semibold">Versions</h2>
          {!c.versions.length ? <p className="text-sm text-fg-3">The first cut appears here after Make it.</p> : (
            <ol className="flex flex-col gap-2">
              {c.versions.map((v, i) => (
                <li key={v.label} className={cx('flex items-center justify-between gap-3 rounded-ctl px-3 py-2.5', i === c.versions.length - 1 ? 'bg-accent-soft' : 'bg-surface-2')}>
                  <span className="min-w-0 text-base"><strong>{v.label}</strong> <span className="text-fg-2">{v.note}</span></span>
                  <span className="flex flex-none items-center gap-2 font-mono text-xs text-fg-3">
                    {v.status === 'making' ? <span className="text-info">making…</span> : v.status === 'failed' ? <span className="text-bad">failed</span> : v.media ? fmtSeconds(v.media.durationMs) : null}
                    <span>{v.credits} cr</span>
                  </span>
                </li>
              ))}
            </ol>
          )}
          {c.versions.length > 0 && <p className="text-xs text-fg-3">Spent on this video so far: {credits(c.spentCredits)}.</p>}
        </Card>
        {c.project && (
          <Card className="flex flex-col gap-2 p-5">
            <h2 className="text-md font-semibold">Where it lives</h2>
            <p className="text-sm text-fg-2">{c.project.inbox ? 'Inbox' : `${c.project.clientName} · ${c.project.title}`}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {c.videoId && <Link href={`/projects/${c.project.id}/videos/${c.videoId}`} className="font-medium text-accent hover:underline">Open the video</Link>}
              {c.run && <Link href={`/runs/${c.run.id}`} className="font-medium text-accent hover:underline">Open the run</Link>}
              <Link href={`/projects/${c.project.id}`} className="font-medium text-accent hover:underline">Open the project</Link>
            </div>
          </Card>
        )}
        <GuardRails />
      </aside>
    </div>
  );
}
