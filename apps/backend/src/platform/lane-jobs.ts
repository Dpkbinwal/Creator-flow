// docs/29 §7 V2: extra job kinds that ride on an execution lane next to its step jobs.
//
// A lane queue carries `step.execute` / `task.execute` envelopes, processed by the orchestration worker. Some work
// needs the same lane's machines but is not a step: a Motion render helper that renders a few checkpoint segments of a
// scene another process is coordinating. A module registers the job name here at startup; the lane worker hands jobs
// with that name to it instead of treating them as steps. Names are dotted and never collide with `*.execute`.
import type { QueueName } from './queues';

export type LaneJobHandler = (data: unknown, signal: AbortSignal) => Promise<unknown>;

const handlers = new Map<string, { queue: QueueName; fn: LaneJobHandler }>();

export const LaneJobs = {
  register(queue: QueueName, name: string, fn: LaneJobHandler): void {
    if (/\.execute$/.test(name)) throw new Error(`Lane job name ${name} is reserved for steps and tasks`);
    handlers.set(name, { queue, fn });
  },
  /** The handler for a job on `queue`, or undefined for an ordinary step/task envelope. */
  get(queue: QueueName, name: string): LaneJobHandler | undefined {
    const h = handlers.get(name);
    return h && h.queue === queue ? h.fn : undefined;
  },
  names(): string[] {
    return [...handlers.keys()];
  },
};
