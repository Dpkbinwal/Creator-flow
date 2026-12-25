'use client';
// Create chat (docs/38 §3.1): ask for a video in plain words; nothing is spent until Make it.
import { CreateHome } from '../../../components/create-chat';
import { PageHeader } from '../../../components/ui';

export default function CreatePage() {
  return (
    <>
      <PageHeader title="Create" subtitle="Ask for a video in plain words. Nothing is spent until you press Make it." />
      <CreateHome />
    </>
  );
}
