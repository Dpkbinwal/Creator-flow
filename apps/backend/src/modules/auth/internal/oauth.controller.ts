import { Body, Controller, Delete, Get, HttpCode, Options, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AppError } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { CurrentAuth, Public, type AuthContext } from './context';
import { OAuthError, OAuthService, type AuthorizeRequest } from './oauth.service';

/** OAuth endpoints answer in RFC 6749 shape ({ error, error_description }), never cached, open to browser clients. */
function send(res: Response, fn: () => Promise<unknown>, status = 200) {
  res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache', 'Access-Control-Allow-Origin': '*' });
  return fn().then(
    (body) => (body === undefined ? res.status(status).end() : res.status(status).json(body)),
    (e: unknown) => {
      if (e instanceof OAuthError) return res.status(e.status).json({ error: e.error, error_description: e.message });
      throw e;
    },
  );
}
const cors = (res: Response) => res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version', 'Access-Control-Max-Age': '600' }).status(204).end();
const asApp = (e: unknown) => (e instanceof OAuthError ? new AppError(e.status === 404 ? 404 : 400, e.status === 404 ? 'NOT_FOUND' : 'VALIDATION_FAILED', e.message, { error: e.error }) : e);

/**
 * docs/29 §6.2. Discovery documents are also served at the web origin's /.well-known/… paths (Next rewrites).
 * The authorization endpoint itself is the web page /oauth/authorize (consent), which calls `authorize/check` and
 * `authorize` below with the person's session.
 */
@Controller('oauth')
export class OAuthController {
  constructor(
    private readonly oauth: OAuthService,
    private readonly prisma: PrismaService,
  ) {}

  @Public() @Get('metadata/resource')
  resource(@Res() res: Response) { return send(res, async () => this.oauth.resourceMetadata()); }

  @Public() @Get('metadata/server')
  server(@Res() res: Response) { return send(res, async () => this.oauth.serverMetadata()); }

  @Public() @Options(['register', 'token', 'revoke', 'metadata/resource', 'metadata/server'])
  preflight(@Res() res: Response) { return cors(res); }

  @Public() @Post('register')
  register(@Body() body: Record<string, unknown>, @Res() res: Response) { return send(res, () => this.oauth.register(body ?? {}), 201); }

  @Public() @Post('token')
  token(@Body() body: Record<string, unknown>, @Res() res: Response) { return send(res, () => this.oauth.token(body ?? {})); }

  @Public() @Post('revoke')
  revoke(@Body() body: Record<string, unknown>, @Res() res: Response) {
    return send(res, async () => { await this.oauth.revoke(typeof body?.token === 'string' ? body.token : undefined); return {}; });
  }

  /** Consent page: what is asking, for what, into which workspace. */
  @Get('authorize/check')
  async check(@CurrentAuth() a: AuthContext, @Query() q: AuthorizeRequest) {
    try {
      const c = await this.oauth.check(q);
      const ws = await this.prisma.workspace.findUnique({ where: { id: a.workspaceId }, select: { name: true } });
      return { ...c, workspace: { id: a.workspaceId, name: ws?.name ?? '' }, role: a.role };
    } catch (e) { throw asApp(e); }
  }

  @Post('authorize')
  @HttpCode(200)
  async authorize(@CurrentAuth() a: AuthContext, @Body() body: AuthorizeRequest & { approve?: boolean }) {
    try {
      return await this.oauth.decide(a, body ?? {}, body?.approve === true);
    } catch (e) { throw asApp(e); }
  }

  @Get('connections')
  connections(@CurrentAuth() a: AuthContext) { return this.oauth.connections(a); }

  @Delete('connections/:id')
  @HttpCode(204)
  async disconnect(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    try { await this.oauth.disconnect(a, id); } catch (e) { throw asApp(e); }
  }
}
