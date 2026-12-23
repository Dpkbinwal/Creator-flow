import { Injectable } from '@nestjs/common';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { MessagesService } from '../../notifications/public';
import { AccountsService, type ConnectLinkView } from './accounts.service';

const NAME: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', threads: 'Threads' };

/**
 * docs/35 G17: email a client their connect link (the client's contact email unless another address is given), and
 * "Ask client to reconnect" for an account whose sign-in expired. The link itself is the one from AccountsService
 * (one live link per client); this only sends it.
 */
@Injectable()
export class ConnectRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly messages: MessagesService,
    private readonly audit: AuditService,
  ) {}

  /** Emails the link. `fresh` makes a new link (replacing the old); otherwise the live one is reused when there is one. */
  async send(a: AuthContext, clientId: string, opts: { sendTo?: string; fresh: boolean; reconnect?: { platform: string; account: string } }) {
    const client = await this.prisma.client.findFirst({ where: { id: clientId, workspaceId: a.workspaceId }, select: { id: true, name: true, contactEmail: true } });
    if (!client) throw Errors.notFound('Client');
    const to = opts.sendTo ?? client.contactEmail;
    if (!to) throw Errors.conflict(`${client.name} has no contact email. Add one on the client page, or type the address to send to.`);
    const link: ConnectLinkView = (!opts.fresh && (await this.accounts.currentLink(a, clientId))) || (await this.accounts.createLink(a, clientId));
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId }, select: { name: true } });
    const sender = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { name: true } });
    const reason = opts.reconnect
      ? `The ${NAME[opts.reconnect.platform] ?? opts.reconnect.platform} account ${opts.reconnect.account} needs to be connected again (its sign-in expired or was withdrawn), so scheduled posts can keep publishing.`
      : 'Connect your social accounts so we can publish the videos you approve, at the times you agreed.';
    const token = link.url.split('/connect/')[1] ?? '';
    const sent = await this.messages.send({
      workspaceId: a.workspaceId, channel: 'email', to, kind: 'social.connect_request', redact: token ? [token] : [],
      template: 'social.connect_request',
      vars: { clientName: client.name, workspaceName: ws.name, senderName: sender.name, reason, link: link.url, expiresAt: new Date(link.expiresAt).toUTCString().slice(0, 16) },
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: opts.reconnect ? 'connect_link.reconnect_request' : 'connect_link.sent', targetType: 'client', targetId: clientId, after: { to, ...(opts.reconnect ? { platform: opts.reconnect.platform } : {}) }, ip: a.ip });
    return { link, sentTo: to, emailed: sent.status !== 'failed', simulated: sent.status === 'simulated' };
  }

  /** "Ask client to reconnect" on an account that needs it. */
  async reconnect(a: AuthContext, accountId: string, sendTo?: string) {
    const acc = await this.prisma.socialAccount.findFirst({ where: { id: accountId, workspaceId: a.workspaceId }, select: { clientId: true, platform: true, displayName: true, status: true } });
    if (!acc) throw Errors.notFound('Social account');
    if (acc.status === 'connected') throw Errors.conflict('This account is connected; there is nothing to reconnect.');
    return this.send(a, acc.clientId, { sendTo, fresh: false, reconnect: { platform: acc.platform, account: acc.displayName } });
  }
}
