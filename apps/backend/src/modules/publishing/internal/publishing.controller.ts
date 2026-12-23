import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AccountsQuery, CreatePostsBody, PLATFORM_RULES, PostsQuery, SOCIAL_PLATFORMS, UnpublishPostBody, UpdatePostBody, type SocialPlatform } from '@cf/shared';
import { publishSimulation } from '../../../platform/config';
import { parse } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AuthContext, CurrentAuth, Public, RequireVerifiedEmail, SessionsService, SESSION_COOKIE, Act } from '../../auth/public';
import { MediaService } from '../../media/public';
import { AccountsService } from './accounts.service';
import { ConnectRequestsService } from './connect-requests.service';
import { PostsService } from './posts.service';

const platformOf = (p: string): SocialPlatform => {
  if (!(SOCIAL_PLATFORMS as readonly string[]).includes(p)) throw new NotFoundException('Unknown platform');
  return p as SocialPlatform;
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// docs/35 G17: `send` emails the new link to the client's contact email, or to `sendTo`.
const LinkBody = z.object({ clientId: z.string().uuid(), send: z.boolean().optional(), sendTo: z.string().trim().toLowerCase().email().max(320).optional() });
const SendLinkBody = z.object({ clientId: z.string().uuid(), sendTo: z.string().trim().toLowerCase().email().max(320).optional() }).strict();
const ReconnectBody = z.object({ sendTo: z.string().trim().toLowerCase().email().max(320).optional() }).strict();

/** The client's side of a connect link: no login, the token in the URL is the only key. */
@Public()
@Controller('public/connect-links')
export class ConnectLinkController {
  constructor(private readonly accounts: AccountsService) {}

  @Get(':token')
  async portal(@Param('token') token: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
    return this.accounts.linkPortal(token, req.ip ?? null);
  }

  /** A browser navigation: sends the client to the platform's sign-in page. */
  @Get(':token/connect/:platform')
  async connect(@Param('token') token: string, @Param('platform') p: string, @Req() req: Request, @Res() res: Response) {
    try {
      res.redirect(302, await this.accounts.linkConnectUrl(token, platformOf(p), req.ip ?? null));
    } catch (e) {
      res.redirect(302, `/connect/${encodeURIComponent(token)}?error=start&message=${encodeURIComponent((e as Error).message)}`);
    }
  }
}

/** Social accounts + OAuth (docs/09 §2.7). Members can list and check; only admins connect, disconnect and manage connect links. */
@Controller('social-accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService, private readonly sessions: SessionsService, private readonly requests: ConnectRequestsService) {}

  @Act('account.read')
  @Get()
  list(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.accounts.list(a, parse(AccountsQuery, q).clientId);
  }

  /** Which platforms connect for real (credentials configured) and which use the simulator. */
  @Get('modes')
  modes() {
    return { items: this.accounts.modes() };
  }

  /** Starts OAuth: a browser navigation that redirects to the platform's consent page. */
  @Act('account.connect')
  @Get('connect/:platform')
  @RequireVerifiedEmail()
  async connect(@CurrentAuth() a: AuthContext, @Param('platform') p: string, @Query('clientId', ParseUUIDPipe) clientId: string, @Query('returnTo') returnTo: string | undefined, @Res() res: Response) {
    res.redirect(302, await this.accounts.connectUrl(a, platformOf(p), clientId, returnTo));
  }

  /**
   * The platform redirects back here with a code (or an error); this is the one redirect URI registered with each platform.
   * Public, because a client finishing a connect-link sign-in has no session. A team sign-in still needs the
   * signed-in member who started it: the session is read here and the service checks it matches the state.
   */
  @Public()
  @Get('callback/:platform')
  async callback(@Param('platform') p: string, @Query() q: { state?: string; code?: string; error?: string }, @Req() req: Request, @Res() res: Response) {
    const platform = platformOf(p);
    const ip = req.ip ?? null;
    const st = typeof q.state === 'string' ? await this.accounts.peekState(q.state) : null;
    if (st?.linkToken) return res.redirect(302, await this.accounts.callback(null, platform, q, ip));
    const s = await this.sessions.resolve(req.cookies?.[SESSION_COOKIE]);
    if (!s || !s.workspaceId) return res.redirect(302, `/login?next=${encodeURIComponent('/social')}`);
    // Same rules the session guard applies to a signed-in route: no read-only support sessions, no suspended workspace.
    if (s.readOnly || (s.workspaceStatus !== 'active' && !s.impersonatorUserId)) return res.redirect(302, '/social?error=forbidden&message=' + encodeURIComponent('Accounts cannot be connected from this session.'));
    // The member who started the sign-in must still be allowed to connect (an admin demoted mid-flow is refused).
    if (s.role !== 'owner' && s.role !== 'admin') return res.redirect(302, '/social?error=forbidden&message=' + encodeURIComponent('Only workspace admins can connect accounts.'));
    const a = { userId: s.userId, workspaceId: s.workspaceId, role: s.role ?? 'editor', platformRole: s.platformRole, emailVerified: s.emailVerified, impersonatorUserId: s.impersonatorUserId, readOnly: s.readOnly, sessionId: s.sessionId, csrfToken: s.csrfToken, ip } as AuthContext;
    res.redirect(302, await this.accounts.callback(a, platform, q));
  }

  /** Client connect link (one per client): the current one, a new one (replaces the old), or revoke. */
  @Act('account.connect')
  @Get('connect-links')
  link(@CurrentAuth() a: AuthContext, @Query('clientId', ParseUUIDPipe) clientId: string) {
    return this.accounts.currentLink(a, clientId).then((link) => ({ link }));
  }

  @Act('account.connect')
  @Post('connect-links')
  @RequireVerifiedEmail()
  async createLink(@CurrentAuth() a: AuthContext, @Body() body: { clientId?: string }) {
    const b = parse(LinkBody, body);
    if (b.send || b.sendTo) {
      const r = await this.requests.send(a, b.clientId, { sendTo: b.sendTo, fresh: true });
      return { ...r.link, sentTo: r.sentTo, emailed: r.emailed };
    }
    return this.accounts.createLink(a, b.clientId);
  }

  /** docs/35 G17: email the live link again (or a new one if none is live). */
  @Act('account.connect')
  @Post('connect-links/send')
  @RequireVerifiedEmail()
  @HttpCode(200)
  async sendLink(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    const b = parse(SendLinkBody, body);
    const r = await this.requests.send(a, b.clientId, { sendTo: b.sendTo, fresh: false });
    return { ...r.link, sentTo: r.sentTo, emailed: r.emailed };
  }

  /** docs/35 G17: "Ask client to reconnect" for an account that needs it. */
  @Act('account.connect')
  @Post(':id/reconnect-request')
  @RequireVerifiedEmail()
  @HttpCode(200)
  async reconnectRequest(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const r = await this.requests.reconnect(a, id, parse(ReconnectBody, body ?? {}).sendTo);
    return { ...r.link, sentTo: r.sentTo, emailed: r.emailed };
  }

  @Act('account.connect')
  @Delete('connect-links')
  @HttpCode(204)
  async revokeLink(@CurrentAuth() a: AuthContext, @Query('clientId', ParseUUIDPipe) clientId: string) {
    await this.accounts.revokeLink(a, clientId);
  }

  /** Simulation only: the stand-in for the platform's consent screen. */
  @Public()
  @Get('sim-consent/:platform')
  async consent(@Param('platform') p: string, @Query('state') state: string, @Res() res: Response) {
    if (!publishSimulation) throw new NotFoundException();
    res.type('html').set('Cache-Control', 'no-store').send(await this.accounts.consentPage(platformOf(p), state ?? ''));
  }

  @Act('account.disconnect')
  @Delete(':id')
  disconnect(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.accounts.disconnect(a, id);
  }

  @Post(':id/refresh')
  @HttpCode(200)
  check(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.accounts.check(a, id);
  }
}

/** Posts and the calendar (docs/09 §2.7). */
@Controller()
export class PostsController {
  constructor(private readonly posts: PostsService) {}

  @Get('versions/:id/publish-setup')
  setup(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.posts.setup(a, id);
  }

  @Act('post.schedule')
  @Post('versions/:id/posts')
  create(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.posts.create(a, id, parse(CreatePostsBody, body));
  }

  @Act('post.read')
  @Get('posts')
  list(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.posts.list(a, parse(PostsQuery, q));
  }

  @Act('post.read')
  @Get('posts/:id')
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.posts.get(a, id);
  }

  @Patch('posts/:id')
  update(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.posts.update(a, id, parse(UpdatePostBody, body));
  }

  @Post('posts/:id/retry')
  @HttpCode(200)
  retry(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.posts.retry(a, id);
  }

  @Post('posts/:id/publish-now')
  @HttpCode(200)
  publishNow(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.posts.retry(a, id, true);
  }

  @Act('post.cancel')
  @Delete('posts/:id')
  cancel(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.posts.cancel(a, id);
  }

  /** docs/35 G18: take a live post down (delete on the platform, or mark it already deleted there). */
  @Act('post.unpublish')
  @Post('posts/:id/unpublish')
  @HttpCode(200)
  unpublish(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.posts.unpublish(a, id, parse(UnpublishPostBody, body ?? {}).mode);
  }

  @Get('posts/:id/attempts')
  attempts(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.posts.attempts(a, id);
  }
}

/**
 * Meta's data deletion callback (App Review) and the status page it links people to. Public: Meta signs the request
 * with the app secret; the status is looked up by its one-time confirmation code.
 */
@Public()
@Controller()
export class DataDeletionController {
  constructor(private readonly accounts: AccountsService) {}

  @Post('platforms/meta/data-deletion')
  @HttpCode(200)
  meta(@Body() body: { signed_request?: string } | undefined) {
    return this.accounts.metaDataDeletion(body?.signed_request);
  }

  @Get('data-deletion/:code')
  status(@Param('code') code: string) {
    return this.accounts.deletionStatus(code.toUpperCase());
  }
}

/** Simulation only: the "live post" page a permalink opens (E2E-06: links open). */
@Public()
@Controller('sim-platform')
export class SimPlatformController {
  constructor(private readonly prisma: PrismaService, private readonly media: MediaService) {}

  @Get(':platform/:externalId')
  async page(@Param('platform') p: string, @Param('externalId') externalId: string, @Res() res: Response) {
    if (!publishSimulation) throw new NotFoundException();
    const platform = platformOf(p);
    const row = await this.prisma.simPlatformPost.findFirst({ where: { platform, externalId, status: 'published' } });
    if (!row) throw new NotFoundException('This post does not exist on the simulated platform.');
    const name = PLATFORM_RULES[platform].name;
    const video = row.assetId ? await this.media.signedUrl(row.assetId, 3600) : null;
    const caption = row.caption.replace(/\ncf:[0-9a-f]{12}$/, '');
    res.type('html').set('Cache-Control', 'no-store').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(row.title ?? caption.slice(0, 60) ?? name)} · ${name} (simulated)</title>
<style>body{margin:0;font:15px/1.5 system-ui,Segoe UI,Arial;background:#0f0f10;color:#f4f4f5;display:grid;place-items:center;min-height:100vh}main{max-width:420px;width:calc(100% - 24px);padding:16px 0}
video{width:100%;aspect-ratio:9/16;background:#000;border-radius:14px}.t{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#a1a1aa}h1{font-size:18px;margin:10px 0 6px}p{white-space:pre-wrap;color:#d4d4d8}</style></head>
<body><main><p class="t">${esc(name)} · simulated live post · ${esc(externalId)}</p>${video ? `<video src="${esc(video)}" controls playsinline></video>` : ''}
${row.synthetic ? `<p class="t" data-ai-label>ⓘ ${esc(PLATFORM_RULES[platform].aiLabel)}</p>` : ''}<h1>${esc(row.title ?? '')}</h1><p>${esc(caption)}</p><p class="t">Published ${row.publishedAt?.toISOString() ?? ''} · account ${esc(row.accountExternalId)}</p></main></body></html>`);
  }
}
