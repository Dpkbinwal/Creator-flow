// Test helper (docs/23): rows that belong to a video (runs, scripts, media versions, approvals, posts) need its id.
// Tests that build rows directly use the project's newest video, created as Video #1 when the project has none.
import type { PrismaClient } from '@prisma/client';
import { latestVideo } from '../src/platform/videos';

export async function videoOf(prisma: PrismaClient, projectId: string): Promise<string> {
  const p = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, workspaceId: true, clientId: true } });
  return (await latestVideo(prisma, p)).id;
}
