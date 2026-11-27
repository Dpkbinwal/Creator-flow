/**
 * NFR-OBS-01 (docs/22 G6): every log line written while a job runs carries run_id, step_id, job_id, attempt and
 * provider, through every await, without any logger being passed around; parallel jobs never mix their fields.
 */
import { Writable } from 'node:stream';
import pino from 'pino';
import { addLogContext, logContext, withLogContext } from '../src/platform/log-context';

/** A pino logger like the app's (same mixin) that keeps its lines in memory. */
function capture() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({ write(chunk, _enc, cb) { lines.push(JSON.parse(String(chunk))); cb(); } });
  return { log: pino({ mixin: logContext }, stream), lines };
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

describe('NFR-OBS-01: job identity on every log line', () => {
  it('fields follow the job through awaits and timers; attempt and provider are added once known', async () => {
    const { log, lines } = capture();
    await withLogContext({ queue: 'orchestration', jobId: 'job-1', runId: 'run-1', stepId: 'step-1' }, async () => {
      log.info('claimed');
      addLogContext({ node: 'script', attempt: 2 });
      await tick();
      addLogContext({ provider: 'gemini-flash' });
      await new Promise<void>((r) => setTimeout(() => { log.warn('deep inside the gateway'); r(); }, 5));
    });
    log.info('after the job');
    expect(lines[0]).toMatchObject({ msg: 'claimed', jobId: 'job-1', runId: 'run-1', stepId: 'step-1', queue: 'orchestration' });
    expect(lines[0]).not.toHaveProperty('attempt');
    expect(lines[1]).toMatchObject({ msg: 'deep inside the gateway', jobId: 'job-1', runId: 'run-1', node: 'script', attempt: 2, provider: 'gemini-flash' });
    expect(lines[2]).not.toHaveProperty('jobId'); // outside any job: nothing attached
  });

  it('two jobs running at the same time keep their own fields', async () => {
    const { log, lines } = capture();
    const job = (id: string, provider: string) => withLogContext({ jobId: id }, async () => {
      await tick(Math.random() * 10);
      addLogContext({ provider });
      await tick(Math.random() * 10);
      log.info(`done ${id}`);
    });
    await Promise.all([job('a', 'kokoro'), job('b', 'gemini-tts'), job('c', 'groq-whisper')]);
    const by = Object.fromEntries(lines.map((l) => [l.msg, l]));
    expect(by['done a']).toMatchObject({ jobId: 'a', provider: 'kokoro' });
    expect(by['done b']).toMatchObject({ jobId: 'b', provider: 'gemini-tts' });
    expect(by['done c']).toMatchObject({ jobId: 'c', provider: 'groq-whisper' });
  });

  it('empty fields are left out; addLogContext outside a job does nothing', () => {
    addLogContext({ provider: 'x' });
    expect(logContext()).toEqual({});
    withLogContext({ jobId: 'j', taskId: null, sceneNo: undefined }, () => expect(logContext()).toEqual({ jobId: 'j' }));
  });
});
