'use client';
// One Create chat conversation (docs/38 §3.1): plan card → Make it → live progress → edit by chat → versions.
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { Conversation } from '../../../../components/create-chat';
import { Icon } from '../../../../components/icons';
import { PageHeader } from '../../../../components/ui';
import { useAgentConversation } from '../../../../lib/agent';

export default function CreateConversationPage() {
  const { id } = useParams<{ id: string }>();
  const c = useAgentConversation(id);
  return (
    <>
      <PageHeader
        title={c.data?.title ?? 'Create'}
        subtitle="Ask for a change in plain words. Every change that spends shows its cost first."
        crumbs={[{ label: 'Create', href: '/create' }, { label: c.data?.title ?? 'Conversation' }]}
        actions={<Link href="/create" className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium text-fg hover:bg-surface-2"><Icon name="plus" className="h-4 w-4" />New video</Link>}
      />
      <Conversation id={id} />
    </>
  );
}
