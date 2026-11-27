/**
 * Grants (or removes) a platform role: `pnpm --filter @cf/backend platform:grant <email> [superadmin|support|none]`.
 * Platform roles are for the SaaS operator only (Admin Panel); customers never need one (ADR-010).
 */
import { PrismaClient } from '@prisma/client';
import { PLATFORM_ROLES, type PlatformRole } from '@cf/shared';
import { config } from './platform/config';

async function main() {
  void config;
  const [emailArg, roleArg = 'superadmin'] = process.argv.slice(2);
  const email = emailArg?.trim().toLowerCase();
  if (!email || !(PLATFORM_ROLES as readonly string[]).includes(roleArg)) {
    throw new Error('Usage: platform:grant <email> [superadmin|support|none]');
  }
  const role = roleArg as PlatformRole;
  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) throw new Error(`No account for ${email}. Sign up first.`);
    await prisma.user.update({ where: { id: user.id }, data: { platformRole: role } });
    if (role === 'none') await prisma.session.deleteMany({ where: { userId: user.id, impersonatorUserId: { not: null } } });
    await prisma.auditLog.create({
      data: { workspaceId: null, actorKind: 'system', action: 'platform.role_granted', targetType: 'user', targetId: user.id, before: { role: user.platformRole }, after: { role, via: 'cli' } },
    });
    console.log(`${email}: platform role ${user.platformRole} → ${role}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
