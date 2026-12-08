import { Injectable } from '@nestjs/common';
import { NODES, type NodeId } from '@cf/shared';
import { AiGateway, type NodeRequest, type NodeResult } from '../../ai-gateway/public';
import { AnalyticsProcessor } from '../../analytics/public';
import { ApprovalProcessor } from '../../approval/public';
import { ContentProcessor, CONTENT_NODES, SKILL_PINS } from '../../content/public';
import { ProductionProcessor, PRODUCTION_NODES } from '../../production/public';
import { PublishProcessor } from '../../publishing/public';

/** Runs one step (or one scene task) and returns its result. */
export type StepRun = (req: NodeRequest, signal: AbortSignal) => Promise<NodeResult>;

export interface StepHandler {
  /** Module that owns the node, for logs and the registry listing. */
  owner: string;
  run: StepRun;
  /**
   * In fake-media simulation (tests, demos) a handler that touches real files, approvals or platforms is replaced by
   * the gateway's stand-in. Content steps only call models, which simulate on their own, so they keep running.
   */
  simulates: boolean;
}

/**
 * docs/29 §5.4 dispatch: one table from pipeline node to the processor that runs it, built once and checked (a node
 * claimed twice fails at startup). It replaces the `handles()` chain in the worker. Nodes without a processor
 * (`start`) and fake-media runs use the AI gateway's stand-in. A content node also names its skill (`skill@major`).
 */
@Injectable()
export class StepHandlerRegistry {
  private readonly table = new Map<NodeId, StepHandler>();
  private readonly fallback: StepHandler;

  constructor(gateway: AiGateway, content: ContentProcessor, production: ProductionProcessor, approval: ApprovalProcessor, publish: PublishProcessor, analytics: AnalyticsProcessor) {
    this.fallback = { owner: 'ai-gateway', run: (req, signal) => gateway.execute(req, signal), simulates: true };
    this.register('content', CONTENT_NODES, (req, signal) => content.process(req, signal), true);
    this.register('production', PRODUCTION_NODES, (req, signal) => production.process(req, signal), false);
    this.register('approval', ['approval'], (req) => approval.process(req), false);
    this.register('publishing', ['publish'], (req) => publish.process(req), false);
    this.register('analytics', ['analytics'], (req) => analytics.process(req), false);
  }

  private register(owner: string, nodes: readonly NodeId[], run: StepRun, simulates: boolean) {
    for (const node of nodes) {
      if (!NODES.some((n) => n.id === node)) throw new Error(`StepHandlerRegistry: ${owner} registers unknown node "${node}"`);
      const had = this.table.get(node);
      if (had) throw new Error(`StepHandlerRegistry: node "${node}" is claimed by both ${had.owner} and ${owner}`);
      this.table.set(node, { owner, run, simulates });
    }
  }

  /** The handler for a node in this run: its processor, or the gateway stand-in (no processor, or fake media). */
  get(node: NodeId, simulate?: NodeRequest['simulate']): StepHandler {
    const h = this.table.get(node);
    if (!h || (simulate?.fakeMedia && !h.simulates)) return this.fallback;
    return h;
  }

  /** Every pipeline node with its owner and skill, for checks and diagnostics. */
  describe(): { node: NodeId; owner: string; skill: string | null }[] {
    return NODES.map((n) => ({ node: n.id, owner: this.table.get(n.id)?.owner ?? this.fallback.owner, skill: SKILL_PINS[n.id] ?? null }));
  }
}
