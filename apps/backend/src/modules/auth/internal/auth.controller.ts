import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ChangeEmailBody,
  ChangePasswordBody,
  CreateWorkspaceBody,
  ForgotPasswordBody,
  LoginBody,
  MobileLoginBody,
  MobileRefreshBody,
  ResetPasswordBody,
  SignupBody,
  SwitchWorkspaceBody,
  TokenBody,
  UpdateMeBody,
} from '@cf/shared';
import { cookieSecure } from '../../../platform/config';
import { Errors } from '../../../platform/errors';
import { parse } from '../../../platform/http';
import { AuthService } from './auth.service';
import { AllowNoWorkspace, AuthContext, clientIp, CurrentAuth, Public, ReadOnlyAllowed } from './context';
import { SESSION_COOKIE } from './guards';
import { SessionsService } from './sessions.service';

export const cookieOpts = { httpOnly: true, secure: cookieSecure, sameSite: 'lax' as const, path: '/' };

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
  ) {}

  @Public()
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { email, password } = parse(LoginBody, body);
    const { token, profile } = await this.auth.login(email, password, clientIp(req), req.header('user-agent') ?? null);
    res.cookie(SESSION_COOKIE, token, { ...cookieOpts, maxAge: SessionsService.TTL_MS });
    return profile;
  }

  /** docs/35 B1: the mobile app signs in and gets bearer tokens (access + refresh), not a cookie. */
  @Public()
  @Post('auth/token')
  @HttpCode(200)
  mobileLogin(@Body() body: unknown, @Req() req: Request) {
    const { email, password, deviceName } = parse(MobileLoginBody, body);
    return this.auth.mobileLogin(email, password, deviceName ?? null, clientIp(req), req.header('user-agent') ?? null);
  }

  /** docs/35 B1: a new access + refresh token pair; the refresh token sent is used up (re-use signs the device out). */
  @Public()
  @Post('auth/token/refresh')
  @HttpCode(200)
  mobileRefresh(@Body() body: unknown, @Req() req: Request) {
    return this.auth.mobileRefresh(parse(MobileRefreshBody, body).refreshToken, clientIp(req));
  }

  /** docs/35 B1: the mobile app signs out (its session ends; other devices stay signed in). */
  @AllowNoWorkspace()
  @ReadOnlyAllowed()
  @Delete('auth/token')
  @HttpCode(204)
  async mobileLogout(@CurrentAuth() a: AuthContext, @Req() req: Request) {
    if (req.cookies?.[SESSION_COOKIE]) throw Errors.validation([{ path: [], message: 'Use POST /auth/logout in the browser.' }]);
    await this.sessions.revoke(a.sessionId);
  }

  /** Self-service sign-up: new owner + new workspace (trial starts on first billing read). Signs the person in. */
  @Public()
  @Post('auth/signup')
  @HttpCode(201)
  async signup(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { token, profile } = await this.auth.signup(parse(SignupBody, body), clientIp(req), req.header('user-agent') ?? null);
    res.cookie(SESSION_COOKIE, token, { ...cookieOpts, maxAge: SessionsService.TTL_MS });
    return profile;
  }

  @Public()
  @Post('auth/verify-email')
  @HttpCode(200)
  verifyEmail(@Body() body: unknown, @Req() req: Request) {
    return this.auth.verifyEmail(parse(TokenBody, body).token, clientIp(req));
  }

  @AllowNoWorkspace()
  @Post('auth/verify-email/resend')
  @HttpCode(200)
  resendVerification(@CurrentAuth() a: AuthContext) {
    return this.auth.resendVerification(a);
  }

  @Public()
  @Post('auth/password/forgot')
  @HttpCode(200)
  forgot(@Body() body: unknown, @Req() req: Request) {
    return this.auth.forgotPassword(parse(ForgotPasswordBody, body).email, clientIp(req));
  }

  @Public()
  @Post('auth/password/reset')
  @HttpCode(200)
  reset(@Body() body: unknown, @Req() req: Request) {
    const { token, password } = parse(ResetPasswordBody, body);
    return this.auth.resetPassword(token, password, clientIp(req));
  }

  @AllowNoWorkspace()
  @ReadOnlyAllowed()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@CurrentAuth() a: AuthContext, @Res({ passthrough: true }) res: Response) {
    await this.sessions.revoke(a.sessionId);
    res.clearCookie(SESSION_COOKIE, cookieOpts);
  }

  @AllowNoWorkspace()
  @Get('me')
  me(@CurrentAuth() a: AuthContext) {
    return this.auth.profile(a);
  }

  @AllowNoWorkspace()
  @Patch('me')
  updateMe(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.auth.updateMe(a, parse(UpdateMeBody, body));
  }

  // ---------- Settings → Security (G27) ----------

  @AllowNoWorkspace()
  @Post('me/email')
  @HttpCode(200)
  changeEmail(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    const { newEmail, password } = parse(ChangeEmailBody, body);
    return this.auth.requestEmailChange(a, newEmail, password);
  }

  @AllowNoWorkspace()
  @Post('me/password')
  @HttpCode(200)
  changePassword(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    const { currentPassword, newPassword } = parse(ChangePasswordBody, body);
    return this.auth.changePassword(a, currentPassword, newPassword);
  }

  @AllowNoWorkspace()
  @ReadOnlyAllowed()
  @Get('me/sessions')
  listSessions(@CurrentAuth() a: AuthContext) {
    return this.auth.listSessions(a);
  }

  @AllowNoWorkspace()
  @Post('me/sessions/revoke-others')
  @HttpCode(200)
  revokeOthers(@CurrentAuth() a: AuthContext) {
    return this.auth.revokeOtherSessions(a);
  }

  @AllowNoWorkspace()
  @Delete('me/sessions/:id')
  @HttpCode(200)
  revokeSession(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.auth.revokeSession(a, id);
  }

  @Post('me/leave-workspace')
  @HttpCode(200)
  leaveWorkspace(@CurrentAuth() a: AuthContext) {
    return this.auth.leaveWorkspace(a);
  }

  /** Multi-workspace users: point this session at another workspace (CSRF token rotates; returned in the profile). */
  @AllowNoWorkspace()
  @Post('auth/switch-workspace')
  @HttpCode(200)
  switchWorkspace(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.auth.switchWorkspace(a, parse(SwitchWorkspaceBody, body).workspaceId);
  }

  @AllowNoWorkspace()
  @Post('workspaces')
  @HttpCode(201)
  createWorkspace(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.auth.createWorkspace(a, parse(CreateWorkspaceBody, body).name);
  }
}
