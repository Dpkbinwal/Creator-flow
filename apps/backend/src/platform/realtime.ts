import { Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { config } from './config';
import { channel } from './queues';

export interface RealtimeEvent {
  type: 'run.status' | 'step.status' | 'task.status' | 'step.event' | 'alert' | 'ai.changed' | 'approval.updated' | 'post.updated' | 'account.updated' | 'analytics.updated' | 'alert.raised' | 'billing.updated';
  payload: Record<string, unknown>;
}

/**
 * Publishes live-status hints to Redis (docs/07 §10). Best effort: events are hints only;
 * the UI refetches GET /runs/:id from Postgres, so a lost event never leaves it wrong.
 */
@Injectable()
export class RealtimePublisher implements OnModuleDestroy {
  private readonly redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  /** In-process listeners (docs/29 §6.4 webhooks): every event published after its transaction committed. */
  private readonly listeners: ((workspaceId: string, e: RealtimeEvent) => void)[] = [];

  onEvent(fn: (workspaceId: string, e: RealtimeEvent) => void) { this.listeners.push(fn); }
  private tell(workspaceId: string, e: RealtimeEvent) {
    for (const fn of this.listeners) { try { fn(workspaceId, e); } catch { /* a listener never breaks publishing */ } }
  }

  constructor() {
    this.redis.on('error', () => {});
  }

  publish(runId: string, workspaceId: string, events: RealtimeEvent[]) {
    for (const e of events) {
      this.tell(workspaceId, e);
      const msg = JSON.stringify(e);
      if (e.type === 'alert') {
        this.redis.publish(channel.workspace(workspaceId), msg).catch(() => {});
        continue;
      }
      this.redis.publish(channel.run(runId), msg).catch(() => {});
      if (e.type === 'run.status') this.redis.publish(channel.workspace(workspaceId), msg).catch(() => {});
    }
  }

  /** Workspace-wide hints (budget alerts, AI settings changed). */
  workspace(workspaceId: string, e: RealtimeEvent) {
    this.tell(workspaceId, e);
    this.redis.publish(channel.workspace(workspaceId), JSON.stringify(e)).catch(() => {});
  }

  /** Run commands that workers must act on immediately (Stop aborts in-flight work). */
  command(runId: string, command: string) {
    this.redis.publish(channel.command(runId), command).catch(() => {});
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }
}
