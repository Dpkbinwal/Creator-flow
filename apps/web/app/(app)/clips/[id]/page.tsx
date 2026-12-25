'use client';
// docs/38 §3.2 Clip finder: one long video's progress, ranked moments, preview and "Make N shorts".
import { useParams } from 'next/navigation';
import { ClipFinder } from '../../../../components/clip-finder';

export default function ClipSourcePage() {
  const { id } = useParams<{ id: string }>();
  return <ClipFinder sourceId={id} />;
}
