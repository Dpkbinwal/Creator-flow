// docs/35 G2: production works from the storyboard the person last saved, not the one the run first made.
// Editing a scene (or regenerating one) saves a new storyboard version that keeps the run id and the scene count, so
// "this run's storyboard" is the newest version in that run's line. A storyboard made by another run of the video is
// a different line (its scene count can differ) and is never mixed in.
import { createHash } from 'crypto';
import type { Prisma, PrismaClient, Scene } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;
const withScenes = { scenes: { orderBy: { sceneNo: 'asc' as const } } };

export async function runStoryboard(db: Db, runId: string | null, videoId: string) {
  const story = runId ? await db.workflowStep.findFirst({ where: { runId, node: 'story', status: 'succeeded' }, select: { outputId: true } }) : null;
  const out = story?.outputId ? await db.stepOutput.findUnique({ where: { id: story.outputId } }) : null;
  const id = (out?.data as { storyboardId?: string } | null)?.storyboardId;
  const made = id ? await db.storyboard.findUnique({ where: { id }, select: { runId: true, version: true } }) : null;
  if (made?.runId) {
    const newest = await db.storyboard.findFirst({ where: { videoId, runId: made.runId, version: { gte: made.version } }, orderBy: { version: 'desc' }, include: withScenes });
    if (newest) return newest;
  }
  if (id) {
    const exact = await db.storyboard.findUnique({ where: { id }, include: withScenes });
    if (exact) return exact;
  }
  // A run without its own Storyboard step works from the video's latest storyboard.
  return db.storyboard.findFirst({ where: { videoId }, orderBy: { version: 'desc' }, include: withScenes });
}

/** What a scene's picture and clip are made from. A different fingerprint means the media is out of date. */
export function sceneSig(s: Pick<Scene, 'prompt' | 'caption' | 'camera' | 'movement' | 'durationMs' | 'hasCharacter' | 'videoModeOverride' | 'assetId' | 'entityIds'>): string {
  return createHash('sha256')
    .update(JSON.stringify([s.prompt, s.caption, s.camera, s.movement, s.durationMs, s.hasCharacter, s.videoModeOverride, s.assetId, [...s.entityIds].sort()]))
    .digest('hex')
    .slice(0, 16);
}
