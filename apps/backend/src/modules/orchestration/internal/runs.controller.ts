import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { ApprovalGateBody, FactReviewBody, NicheGateBody, QcOverrideBody, RunCommandBody, StartRunBody, StepCommandBody, NODE_IDS, resolveEnabledNodes } from '@cf/shared';
import { internalApprovalAllowed } from '../../../platform/config';
import { Errors } from '../../../platform/errors';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth, RequireVerifiedEmail } from '../../auth/public';
import { RunsService } from './runs.service';

// docs/35 G24: filters on the server and keyset paging (cursor = the last run's id), so lists are not capped at 50.
const ListRunsQuery = z.object({
  projectId: z.string().uuid().optional(), videoId: z.string().uuid().optional(), clientId: z.string().uuid().optional(),
  status: z.enum(['active', 'finished', 'completed', 'failed', 'cancelled']).optional(), q: z.string().trim().max(100).optional(),
  cursor: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(200).default(50),
});
const RunStatsQuery = z.object({ clientId: z.string().uuid().optional(), projectId: z.string().uuid().optional() });
const EventsQuery = z.object({ cursor: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(200).default(100) });
const EstimateQuery = z.object({ templateKey: z.enum(['full', 'scriptvoice', 'topic', 'custom']).default('full'), nodes: z.string().optional(), projectId: z.string().uuid().optional(), videoId: z.string().uuid().optional(), videoMode: z.enum(['cheap', 'motion', 'premium']).optional(), targetSeconds: z.coerce.number().int().min(15).max(180).optional() });

/** Runs (docs/09 §2.3). EDT+ unless noted; all lookups are workspace-scoped. */
@Controller()
export class RunsController {
  constructor(private readonly runs: RunsService) {}

  @Act('template.read')
  @Get('templates')
  templates() {
    return { items: this.runs.templates() };
  }

  @Act('run.read')
  @Get('runs/estimate')
  estimate(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    const { templateKey, nodes, projectId, videoId, videoMode, targetSeconds } = parse(EstimateQuery, q);
    const custom = nodes?.split(',').filter((n): n is (typeof NODE_IDS)[number] => (NODE_IDS as string[]).includes(n));
    return this.runs.estimate(a, resolveEnabledNodes(templateKey, custom), projectId, videoMode, videoId, targetSeconds);
  }

  /** docs/35 G24: run counts and AI spend summed in SQL (all runs, not the newest 50), per project and in total. */
  @Act('run.read')
  @Get('runs/stats')
  stats(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.runs.stats(a, parse(RunStatsQuery, q));
  }

  @Act('run.start')
  @Post('projects/:id/runs')
  @RequireVerifiedEmail() // unverified sign-ups can look around but not spend (ADR-010)
  async start(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const r = await this.runs.start(a, { projectId }, parse(StartRunBody, body));
    res.status(201);
    return r;
  }

  /** docs/23: start a run for one video of the project. */
  @Act('run.start')
  @Post('videos/:videoId/runs')
  @RequireVerifiedEmail()
  async startVideo(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const r = await this.runs.start(a, { videoId }, parse(StartRunBody, body));
    res.status(201);
    return r;
  }

  /** docs/35 G21: a stopped run continues as a new run that keeps its finished steps (FR-ORC-03). */
  @Act('run.start')
  @Post('runs/:id/restart')
  @RequireVerifiedEmail()
  async restart(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const r = await this.runs.restart(a, id);
    res.status(201);
    return r;
  }

  @Act('run.read')
  @Get('projects/:id/runs')
  projectRuns(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.runs.list(a, { projectId });
  }

  @Act('run.read')
  @Get('videos/:videoId/runs')
  videoRuns(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string) {
    return this.runs.list(a, { videoId });
  }

  @Act('run.read')
  @Get('runs')
  list(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.runs.list(a, parse(ListRunsQuery, q));
  }

  @Act('run.read')
  @Get('runs/:id')
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.runs.get(a, id);
  }

  @Act('run.read')
  @Get('runs/:id/events')
  events(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    const { cursor, limit } = parse(EventsQuery, q);
    return this.runs.events(a, id, cursor, limit);
  }

  @Act('run.control')
  @Post('runs/:id/commands')
  command(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.runs.runCommand(a, id, parse(RunCommandBody, body).command);
  }

  @Act('run.control')
  @Post('runs/:id/steps/:node/commands')
  stepCommand(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('node') node: string, @Body() body: unknown) {
    const { command, sceneNo, sceneNos, guidance, withClips } = parse(StepCommandBody, body);
    if (sceneNos && command !== 'regenerate') throw Errors.validation({ sceneNos: 'only for regenerating scenes' });
    if (withClips && (node !== 'image' || command !== 'regenerate')) throw Errors.validation({ withClips: 'only for regenerating images' });
    return this.runs.stepCommand(a, id, node, command, sceneNos ?? sceneNo, guidance, withClips);
  }

  @Act('niche.choose')
  @Post('runs/:id/gates/niche')
  niche(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.runs.pickNiche(a, id, parse(NicheGateBody, body).nicheIndex);
  }

  /** docs/29 §8.3: continue past the fact_review gate with a reason; every open contradicted claim is marked overridden (audited). */
  @Act('facts.override')
  @Post('runs/:id/gates/facts')
  @HttpCode(200)
  facts(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.runs.overrideFacts(a, id, parse(FactReviewBody, body).reason);
  }

  /** FR-QC-02: override a failing QC report with a reason (editors and admins; audited). Continues a run waiting at QC review. */
  @Act('qc.override')
  @Post('versions/:id/qc/override')
  @HttpCode(200)
  overrideQc(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.runs.overrideQc(a, id, parse(QcOverrideBody, body).reason);
  }

  /** Interim until the client review portal (Phase 6): an admin records the approval. Off in production. */
  @Act('approval.decide')
  @Post('runs/:id/gates/approval')
  approve(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    if (!internalApprovalAllowed) throw Errors.forbidden('Approvals come from the client review portal.');
    parse(ApprovalGateBody, body);
    return this.runs.approveInternally(a, id);
  }
}
