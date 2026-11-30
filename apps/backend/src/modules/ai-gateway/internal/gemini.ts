// Live adapters for Google AI Studio (Gemini API, REST). docs/22 G1.
//
// - Text (`gemini-flash`): content steps and Motion HTML. JSON mode (responseMimeType), the versioned prompt as the
//   system instruction, and room for the model's thinking on top of the prompt's output budget.
// - Speech (`gemini-tts`): the Hybrid voice fallback after Kokoro. Gemini returns raw 16-bit PCM; we wrap it in a WAV,
//   exactly what the local engines return, so alignment, captions and assembly do not change.
// - Errors: HTTP status via ./http; a blocked prompt, a safety stop or a cut-off answer → BadOutputError, after which
//   the gateway tries the next provider in the route.
import { BadOutputError, providerDef, VOICES } from '@cf/shared';
import { config } from '../../../platform/config';
import type { LiveAdapter } from './adapters';
import { extractJson } from './claude';
import { encodeWav16 } from './engines/wav';
import { vendorJson } from './http';

const VENDOR = 'Gemini';
/** Room for thinking on top of the prompt's own output budget (thinking tokens count toward maxOutputTokens). */
const THINKING_HEADROOM = 8_000;
const MAX_OUTPUT_CAP = 65_536;

interface GeminiPart { text?: string; thought?: boolean; inlineData?: { mimeType?: string; data?: string } }
interface GeminiResponse {
  candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

const headers = (key: string) => ({ 'content-type': 'application/json', 'x-goog-api-key': key });
const generateUrl = (model: string) => `${config.GEMINI_BASE_URL}/v1beta/models/${encodeURIComponent(model)}:generateContent`;

/** Safety stops, recitation and cut-offs are content failures: the next provider may answer. */
function checkFinish(r: GeminiResponse, what: string) {
  if (r.promptFeedback?.blockReason) throw BadOutputError(`Gemini blocked the ${what} prompt (${r.promptFeedback.blockReason}).`);
  const c = r.candidates?.[0];
  if (!c) throw BadOutputError(`Gemini returned no ${what}.`);
  const reason = c.finishReason ?? 'STOP';
  if (reason === 'MAX_TOKENS') throw BadOutputError(`Gemini's ${what} was cut off (MAX_TOKENS).`);
  if (reason !== 'STOP') throw BadOutputError(`Gemini stopped the ${what} early (${reason}).`);
  return c;
}

async function testKey(key: string, signal: AbortSignal) {
  await vendorJson(VENDOR, `${config.GEMINI_BASE_URL}/v1beta/models?pageSize=1`, { method: 'GET', headers: headers(key) }, signal);
}

export function geminiTextAdapter(model = providerDef('gemini-flash')!.model): LiveAdapter {
  return {
    async text(input, key, signal) {
      const r = await vendorJson<GeminiResponse>(VENDOR, generateUrl(model), {
        method: 'POST',
        headers: headers(key),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: input.system }] },
          contents: [{ role: 'user', parts: [...(input.images ?? []).map((im) => ({ inlineData: { mimeType: im.mime, data: im.data.toString('base64') } })), { text: input.user }] }],
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: Math.min(MAX_OUTPUT_CAP, input.maxOutTokens + THINKING_HEADROOM) },
        }),
      }, signal);
      const c = checkFinish(r, 'answer');
      const text = (c.content?.parts ?? []).filter((p) => !p.thought && p.text).map((p) => p.text).join('');
      if (!text.trim()) throw BadOutputError('Gemini returned no text.');
      const u = r.usageMetadata ?? {};
      const tokensOut = (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
      return { text: extractJson(text), units: { tokensIn: u.promptTokenCount ?? 0, tokensOut, thoughtTokens: u.thoughtsTokenCount ?? 0 } };
    },
    test: testKey,
  };
}

/** Our voice catalogue (Kokoro ids) → a Gemini prebuilt voice of the same gender. Gemini detects the language itself. */
export function geminiVoice(voice: string): string {
  return VOICES.find((v) => v.id === voice)?.gender === 'male' ? 'Puck' : 'Kore';
}

/** Raw little-endian 16-bit mono PCM → WAV (the format every later step reads). */
export function pcm16ToWav(pcm: Buffer, sampleRate: number): Buffer {
  const n = Math.floor(pcm.length / 2);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
  return encodeWav16(samples, sampleRate);
}

export function geminiTtsAdapter(model = config.GEMINI_TTS_MODEL): LiveAdapter {
  return {
    // Speed is not a Gemini TTS parameter; the track keeps the model's natural pace (the script length target still holds).
    async speech(input, key, signal) {
      const r = await vendorJson<GeminiResponse>(VENDOR, generateUrl(model), {
        method: 'POST',
        headers: headers(key),
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: input.text }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: geminiVoice(input.voice) } } },
          },
        }),
      }, signal);
      const c = checkFinish(r, 'voice-over');
      const audio = (c.content?.parts ?? []).find((p) => p.inlineData?.data)?.inlineData;
      if (!audio?.data) throw BadOutputError('Gemini returned no audio.');
      const rate = Number(/rate=(\d+)/.exec(audio.mimeType ?? '')?.[1] ?? 24_000);
      const pcm = Buffer.from(audio.data, 'base64');
      const frames = Math.floor(pcm.length / 2);
      if (frames === 0) throw BadOutputError('Gemini returned empty audio.');
      return { data: { wav: pcm16ToWav(pcm, rate), durationMs: Math.round((frames / rate) * 1000), sampleRate: rate }, units: { chars: input.text.length } };
    },
    test: testKey,
  };
}
