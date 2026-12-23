import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AssistantAskBody, SUPPORT_TICKET_STATUSES, SupportTicketBody, SupportTicketPatch, TicketReplyBody, type SupportTicketStatus } from '@cf/shared';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth, PlatformAdmin, roleAtLeast } from '../../auth/public';
import { AssistantService } from './assistant.service';
import { helpLibrary } from './knowledge';

/** "Ask CreatorFlow": every workspace member can ask; each sees only their own conversations and tickets. */
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  /** Help centre (docs/35 G30): the same articles the assistant answers from, filtered by role; ?q searches. */
  @Get('help')
  help(@CurrentAuth() a: AuthContext, @Query('q') q?: string) {
    return { items: helpLibrary(roleAtLeast(a.role, 'admin'), typeof q === 'string' ? q.slice(0, 200) : undefined) };
  }

  @Get('status')
  status(@CurrentAuth() a: AuthContext) { return this.assistant.status(a); }

  @Post('ask')
  @HttpCode(200)
  ask(@CurrentAuth() a: AuthContext, @Body() body: unknown) { return this.assistant.ask(a, parse(AssistantAskBody, body)); }

  @Get('conversations')
  conversations(@CurrentAuth() a: AuthContext) { return this.assistant.conversations(a); }

  @Get('conversations/:id')
  conversation(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.assistant.conversation(a, id); }

  @Post('tickets')
  createTicket(@CurrentAuth() a: AuthContext, @Body() body: unknown) { return this.assistant.createTicket(a, parse(SupportTicketBody, body)); }

  @Get('tickets')
  myTickets(@CurrentAuth() a: AuthContext) { return this.assistant.myTickets(a); }

  /** docs/35 G32: the thread of one of my requests; opening it marks staff replies read. */
  @Get('tickets/:id')
  myTicket(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.assistant.myTicket(a, id); }

  @Post('tickets/:id/replies')
  @HttpCode(201)
  replyToTicket(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.assistant.userReply(a, id, parse(TicketReplyBody, body).body); }
}

/** Admin Panel → Support: tickets handed off from the assistant. Read and resolve: support + superadmin (with TOTP). */
@Controller('platform/support-tickets')
@PlatformAdmin()
export class SupportTicketsController {
  constructor(private readonly assistant: AssistantService) {}

  @Get()
  list(@Query('status') status?: string) {
    return this.assistant.listTickets((SUPPORT_TICKET_STATUSES as readonly string[]).includes(status ?? '') ? (status as SupportTicketStatus) : undefined);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) { return this.assistant.getTicket(id); }

  /** docs/35 G32: answer in the thread (the user gets an email and an unread badge); optionally resolve with it. */
  @Post(':id/replies')
  @HttpCode(201)
  reply(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(TicketReplyBody, body);
    return this.assistant.staffReply(a, id, b.body, !!b.resolve);
  }

  @Patch(':id')
  update(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.assistant.updateTicket(a, id, parse(SupportTicketPatch, body)); }
}
