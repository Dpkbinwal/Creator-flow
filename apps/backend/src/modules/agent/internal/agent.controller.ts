import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { AgentMessageBody, CreateAgentConversationBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth, RequireVerifiedEmail } from '../../auth/public';
import { AgentService } from './agent.service';

/** docs/38 §3.1 Create chat. Every route names its policy action; make and confirm also assert the target routes' actions. */
@Controller('agent/conversations')
export class AgentController {
  constructor(private readonly agent: AgentService) {}

  @Act('agent.read')
  @Get()
  list(@CurrentAuth() a: AuthContext) { return this.agent.list(a); }

  /** A prompt → a conversation; the plan is written in the background (poll GET until `pending` is null). */
  @Act('agent.chat')
  @Post()
  @RequireVerifiedEmail()
  create(@CurrentAuth() a: AuthContext, @Body() body: unknown) { return this.agent.create(a, parse(CreateAgentConversationBody, body)); }

  @Act('agent.read')
  @Get(':id')
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.agent.get(a, id); }

  /** Make it: the video, its script (the outline) and a run. Spends AI budget like Start run. */
  @Act('agent.make')
  @Post(':id/make')
  @HttpCode(200)
  @RequireVerifiedEmail()
  make(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.agent.make(a, id); }

  /** Before Make it: changes the plan. After: the edit planner proposes one change as a confirm card. */
  @Act('agent.chat')
  @Post(':id/messages')
  @HttpCode(200)
  @RequireVerifiedEmail()
  send(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.agent.send(a, id, parse(AgentMessageBody, body).text); }

  @Act('agent.confirm')
  @Post(':id/messages/:messageId/confirm')
  @HttpCode(200)
  @RequireVerifiedEmail()
  confirm(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string) { return this.agent.confirm(a, id, messageId); }

  @Act('agent.chat')
  @Post(':id/messages/:messageId/cancel')
  @HttpCode(200)
  cancel(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('messageId', ParseUUIDPipe) messageId: string) { return this.agent.cancel(a, id, messageId); }
}
