/**
 * Bootstraps a fresh database.
 * - First run (no users): creates the first workspace and its owner from SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD
 *   (min 12 chars) and SEED_WORKSPACE_NAME.
 * - Every run: if SEED_PLATFORM_ADMIN_EMAIL is set and that user exists, makes them the platform super admin
 *   (the operator of the SaaS, who sees the Admin Panel). Use `pnpm --filter @cf/backend platform:grant` for others.
 * Customers then sign up at /signup or are created from the Admin Panel (ADR-010).
 */
import { PrismaClient } from '@prisma/client';
import { config } from './platform/config';
import { hashPassword } from './modules/auth/public';

async function main() {
  void config; // loads + validates .env
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? '';
  const workspaceName = process.env.SEED_WORKSPACE_NAME?.trim() || 'My Agency';
  const platformAdmin = (process.env.SEED_PLATFORM_ADMIN_EMAIL ?? '').trim().toLowerCase();
  const prisma = new PrismaClient();
  try {
    if ((await prisma.user.count()) > 0) {
      console.log('Users already exist; first-workspace seed skipped.');
    } else {
      if (!email || password.length < 12) {
        throw new Error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (at least 12 characters) in .env');
      }
      const passwordHash = await hashPassword(password);
      await prisma.$transaction(async (tx) => {
        const ws = await tx.workspace.create({ data: { name: workspaceName, createdVia: 'seed' } });
        const user = await tx.user.create({ data: { email, name: 'Admin', passwordHash, lastWorkspaceId: ws.id } });
        await tx.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'owner' } });
        await tx.auditLog.create({ data: { workspaceId: ws.id, actorKind: 'system', action: 'seed.admin_created', targetType: 'user', targetId: user.id } });
      });
      console.log(`Created workspace "${workspaceName}" and owner ${email}.`);
    }
    if (platformAdmin) {
      const r = await prisma.user.updateMany({ where: { email: platformAdmin }, data: { platformRole: 'superadmin' } });
      if (r.count) {
        await prisma.auditLog.create({ data: { workspaceId: null, actorKind: 'system', action: 'platform.role_granted', targetType: 'user', after: { email: platformAdmin, role: 'superadmin', via: 'seed' } } });
        console.log(`${platformAdmin} is a platform super admin.`);
      } else {
        console.log(`SEED_PLATFORM_ADMIN_EMAIL ${platformAdmin} has no account yet; sign up first, then re-run seed.`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
