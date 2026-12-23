'use client';
import Link from 'next/link';
import { useIsStaff, useMe } from '../lib/session';
import { Card, PageHeader } from './ui';

/** Pages for platform staff only (docs/35 G30: the engineering guide). Customers get a pointer to the Help centre. */
export function StaffOnly({ title, children }: { title: string; children: React.ReactNode }) {
  const { data: me } = useMe();
  const isStaff = useIsStaff();
  if (!me) return null;
  if (!isStaff) {
    return (
      <>
        <PageHeader title={title} />
        <Card className="p-6 text-sm text-fg-2" data-testid="staff-only">
          This page is for the CreatorFlow team. For how-to answers, open the <Link href="/help" className="text-accent hover:underline">Help centre</Link>.
        </Card>
      </>
    );
  }
  return <>{children}</>;
}
