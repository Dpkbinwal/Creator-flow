/**
 * docs/29 §7 V13: when the local voice threads are backed up, the router tries the route's cloud voice first, and
 * keeps the local engine as the last resort (All Local mode and workspaces without a cloud voice still get a voice-over).
 */
import { providerDef } from '@cf/shared';
import { deferBusyLocalVoice } from '../src/modules/ai-gateway/internal/capabilities';
import { localVoiceBacklog } from '../src/modules/ai-gateway/internal/engines/voice';

const isLocal = (id: string) => providerDef(id)?.tier === 'local';
const local = ['kokoro'];
const cloud = ['gemini-tts'];

it('the catalogue has a local and a cloud speech provider to choose between', () => {
  for (const id of [...local, ...cloud]) expect([id, providerDef(id)?.capabilities.includes('speech')]).toEqual([id, true]);
  expect(isLocal('kokoro')).toBe(true);
  expect(isLocal('gemini-tts')).toBe(false);
});

it('moves the local voice behind the cloud voice only when more than VOICE_BACKLOG_MAX are waiting', () => {
  const order = ['kokoro', 'gemini-tts'];
  expect(deferBusyLocalVoice(order, 'speech', isLocal, { waiting: 3 }, 3)).toEqual({ order, note: null });
  const busy = deferBusyLocalVoice(order, 'speech', isLocal, { waiting: 4 }, 3);
  expect(busy.order).toEqual(['gemini-tts', 'kokoro']);
  expect(busy.note).toMatch(/4 waiting/);
});

it('changes nothing for other capabilities, when turned off, or when there is no alternative', () => {
  const order = ['kokoro', 'gemini-tts'];
  expect(deferBusyLocalVoice(order, 'text', isLocal, { waiting: 50 }, 3).order).toBe(order);
  expect(deferBusyLocalVoice(order, 'speech', isLocal, { waiting: 50 }, 0).order).toBe(order);
  expect(deferBusyLocalVoice(['kokoro'], 'speech', isLocal, { waiting: 50 }, 3)).toEqual({ order: ['kokoro'], note: null });
  expect(deferBusyLocalVoice(['gemini-tts'], 'speech', isLocal, { waiting: 50 }, 3).order).toEqual(['gemini-tts']);
});

it('reports no backlog before the real engine is used (sim mode in tests)', () => {
  expect(localVoiceBacklog()).toEqual({ waiting: 0, workers: 0 });
});
