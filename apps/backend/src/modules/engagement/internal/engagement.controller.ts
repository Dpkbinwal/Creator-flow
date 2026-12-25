import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import {
  InboxEnabledBody, InboxQuery, InboxRefreshBody, SaveReplyDraftBody, SendReplyBody,
  type CommentView, type InboxRefreshResult, type InboxSettingsView, type InboxView,
} from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { InboxService } from './inbox.service';
import { InboxSyncService } from './sync.service';

/**
 * docs/38 §3.8 Engagement inbox. HTTP only: the rules live in InboxService; reading and sorting comments run on a
 * worker (the 15-minute pass, or "Refresh" on the interactive lane), so no route makes an AI call.
 */
@Controller()
export class EngagementController {
  constructor(private readonly inboxes: InboxService, private readonly sync: InboxSyncService) {}

  /** The sorted list, newest first, with counts per intent (same client filter) and permission gaps. */
  @Act('inbox.read')
  @Get('inbox')
  inbox(@CurrentAuth() a: AuthContext, @Query() q: unknown): Promise<InboxView> {
    return this.inboxes.inbox(a, parse(InboxQuery, q));
  }

  /** Read and sort comments now (otherwise every 15 minutes). */
  @Act('inbox.manage')
  @Post('inbox/refresh')
  @HttpCode(200)
  refresh(@CurrentAuth() a: AuthContext, @Body() body: unknown): Promise<InboxRefreshResult> {
    return this.sync.refresh(a, parse(InboxRefreshBody, body ?? {}).clientId);
  }

  @Act('inbox.read')
  @Get('inbox/settings')
  settings(@CurrentAuth() a: AuthContext): Promise<InboxSettingsView> {
    return this.inboxes.settings(a);
  }

  /** Admin: the workspace switch. On = new connections also ask the platforms for the comment permissions. */
  @Act('inbox.settings')
  @Put('inbox/settings')
  setEnabled(@CurrentAuth() a: AuthContext, @Body() body: unknown): Promise<InboxSettingsView> {
    return this.inboxes.setEnabled(a, parse(InboxEnabledBody, body).enabled);
  }

  /** Admin: leave one client out of the inbox (or bring it back). */
  @Act('inbox.settings')
  @Put('inbox/settings/clients/:clientId')
  setClient(@CurrentAuth() a: AuthContext, @Param('clientId', ParseUUIDPipe) clientId: string, @Body() body: unknown): Promise<InboxSettingsView> {
    return this.inboxes.setClientEnabled(a, clientId, parse(InboxEnabledBody, body).enabled);
  }

  @Act('inbox.read')
  @Get('comments/:id')
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<CommentView> {
    return this.inboxes.get(a, id);
  }

  /** Saves the edited reply draft. */
  @Act('inbox.manage')
  @Patch('comments/:id')
  saveDraft(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<CommentView> {
    return this.inboxes.saveDraft(a, id, parse(SaveReplyDraftBody, body).replyDraft);
  }

  /** Posts the reply on the platform (idempotent: a comment is answered once). */
  @Act('inbox.reply')
  @Post('comments/:id/reply')
  @HttpCode(200)
  reply(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<CommentView> {
    return this.inboxes.reply(a, id, parse(SendReplyBody, body).text);
  }

  @Act('inbox.hide')
  @Post('comments/:id/hide')
  @HttpCode(200)
  hide(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<CommentView> {
    return this.inboxes.hide(a, id);
  }

  /** Done without a reply. */
  @Act('inbox.manage')
  @Post('comments/:id/dismiss')
  @HttpCode(200)
  dismiss(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<CommentView> {
    return this.inboxes.dismiss(a, id);
  }

  /** Emails the comment to the client's contact as a lead (once). */
  @Act('inbox.lead')
  @Post('comments/:id/lead')
  @HttpCode(200)
  lead(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<CommentView> {
    return this.inboxes.lead(a, id);
  }
}
