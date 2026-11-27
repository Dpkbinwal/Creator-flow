'use client';
// What a person decides on one video page (docs/23, ADR-013): a late video (post late / skip) and its approval
// (a team member approves in the app, or asks for changes) — without the client portal.
import type { ApprovalView, VideoDetail } from '@cf/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '../lib/api';
import { useLateDecision, useTeamDecision } from '../lib/schedule';
import { confirmDialog } from './confirm';
import { Icon } from './icons';
import { Button, ErrorBanner, Textarea } from './ui';

export function VideoDecisions({ video, projectId }: { video: VideoDetail; projectId: string }) {
  const late = useLateDecision(video.id, projectId);
  const team = useTeamDecision(projectId, video.id);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const pending = useQuery({
    queryKey: ['approvals', 'video', video.id],
    enabled: ['in_review', 'late'].includes(video.status),
    queryFn: async () => (await api<{ items: ApprovalView[] }>(`/approvals?status=open&videoId=${video.id}`)).data.items,
  });
  const ap = pending.data?.find((x) => x.status === 'pending');

  return (
    <>
      {video.status === 'late' && !video.lateDecision && (
        <div role="alert" className="mb-6 flex flex-wrap items-center gap-3 rounded-card border border-bad/40 bg-bad/5 px-4 py-3">
          <span className="grid h-8 w-8 place-items-center rounded-full bg-bad/15 text-bad"><Icon name="clock" className="h-4 w-4" /></span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">This video missed its slot{video.slotAt ? ` (${new Date(video.slotAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })})` : ''}</span>
            <span className="block text-sm text-fg-2">Post it as soon as it is approved, or skip it. The client can answer from the review link too.</span>
          </span>
          <Button variant="secondary" disabled={late.isPending} onClick={async () => { if (await confirmDialog({ title: `Skip video #${video.seq}?`, body: 'Its run stops and it will not be posted. Everything it made stays in the project.', confirmLabel: 'Skip video', cancelLabel: 'Keep it', tone: 'warn' })) late.mutate('skip'); }}>Skip</Button>
          <Button disabled={late.isPending} onClick={() => late.mutate('post_late')}>Post late</Button>
          <div className="w-full empty:hidden"><ErrorBanner error={late.error} /></div>
        </div>
      )}
      {video.status === 'late' && video.lateDecision === 'post_late' && (
        <p className="mb-6 flex items-center gap-2 rounded-card border border-line bg-surface-2 px-4 py-3 text-sm text-fg-2"><Icon name="check" className="h-4 w-4 text-ok" />Missed its slot: it posts as soon as it is approved.</p>
      )}
      {ap && (
        <div className="mb-6 rounded-card border border-warn/40 bg-warn-soft/40 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-warn-soft text-warn"><Icon name="shield" className="h-4 w-4" /></span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Version {ap.version} is waiting for approval</span>
              <span className="block text-sm text-fg-2">Approve it here, or send it to the client from <Link href={`/approvals?id=${ap.id}`} className="underline-offset-2 hover:underline">Client Approval</Link>.</span>
            </span>
            <Button variant="secondary" disabled={team.isPending} onClick={() => setAsking(!asking)}>Request changes</Button>
            <Button disabled={team.isPending} onClick={() => team.mutate({ approvalId: ap.id, decision: 'approve' })}><Icon name="check" className="h-3.5 w-3.5" />Approve</Button>
          </div>
          {asking && (
            <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); team.mutate({ approvalId: ap.id, decision: 'request_changes', comment: note.trim() }, { onSuccess: () => { setAsking(false); setNote(''); } }); }}>
              <Textarea aria-label="What should change" rows={2} className="min-w-[240px] flex-1" value={note} placeholder="What should change?" onChange={(e) => setNote(e.target.value)} />
              <Button type="submit" variant="secondary" disabled={!note.trim() || team.isPending}>Send</Button>
            </form>
          )}
          <div className="empty:hidden"><ErrorBanner error={team.error} /></div>
        </div>
      )}
    </>
  );
}
