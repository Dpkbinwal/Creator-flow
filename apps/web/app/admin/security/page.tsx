'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MfaGate } from '../../../components/admin-mfa';
import { Icon } from '../../../components/icons';
import { Card, PageHeader, Skeleton } from '../../../components/ui';
import { api } from '../../../lib/api';
import { fmtDateTime, type PlatformMfaStatus } from '../../../lib/platform';
import { useMe } from '../../../lib/session';

/** Your own Admin Panel security: two-factor status (and optional setup where it is not yet required). */
export default function SecurityPage() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const mfa = useQuery({ queryKey: ['platform-mfa'], queryFn: async () => (await api<PlatformMfaStatus>('/platform/mfa')).data });
  const m = mfa.data;
  return (
    <>
      <PageHeader title="Your security" subtitle="Two-factor authentication for the Admin Panel." />
      <div className="max-w-[680px]">
        {!m || !me ? <Skeleton className="h-40 w-full rounded-card" /> : m.enabled ? (
          <Card className="flex items-start gap-3 p-5">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-ok-soft text-ok"><Icon name="check" className="h-5 w-5" /></span>
            <div>
              <p className="font-medium">Two-factor is on</p>
              <p className="mt-1 text-sm text-fg-2">This session is verified until {fmtDateTime(m.verifiedUntil)}. Lost your phone? Another super admin can reset it from Users.</p>
              <p className="mt-1 text-sm text-fg-3">{m.required ? 'Required on this installation.' : 'Optional on this installation (required in production).'}</p>
            </div>
          </Card>
        ) : (
          <Card className="p-6"><MfaGate inline status={m} email={me.email} onDone={() => qc.invalidateQueries({ queryKey: ['platform-mfa'] })} /></Card>
        )}
      </div>
    </>
  );
}
