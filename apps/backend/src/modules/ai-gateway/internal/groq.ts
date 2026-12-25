// Live adapters for Groq (OpenAI-compatible REST). docs/22 G1.
//
// - Text (`groq-llama`): the Hybrid text fallback after Gemini. JSON mode, versioned system prompt.
// - Transcribe (`groq-whisper`): word timestamps for captions. As with the local engine (spike S6), this is alignment,
//   not recognition: Whisper's words and times are mapped back onto the SCRIPT words with onset snapping, so captions
//   always show the script text. Audio goes up as 16 kHz mono WAV (Whisper's native rate, a third of the bytes).
import { BadOutputError, providerDef } from '@cf/shared';
import { config } from '../../../platform/config';
import type { LiveAdapter } from './adapters';
import { extractJson } from './claude';
import { alignScript, frameEnergy, scriptWords, type AsrChunk } from './engines/align-words';
import { decodeWav, encodeWav16, resampleLinear } from './engines/wav';
import { vendorJson } from './http';

const VENDOR = 'Groq';
const WHISPER_RATE = 16_000;

const auth = (key: string) => ({ authorization: `Bearer ${key}` });

async function testKey(key: string, signal: AbortSignal) {
  await vendorJson(VENDOR, `${config.GROQ_BASE_URL}/models`, { method: 'GET', headers: auth(key) }, signal);
}

interface ChatResponse {
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export function groqTextAdapter(model = providerDef('groq-llama')!.model): LiveAdapter {
  return {
    async text(input, key, signal) {
      const r = await vendorJson<ChatResponse>(VENDOR, `${config.GROQ_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { ...auth(key), 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.user }],
          max_tokens: input.maxOutTokens,
          response_format: { type: 'json_object' },
        }),
      }, signal);
      const c = r.choices?.[0];
      if (c?.finish_reason === 'length') throw BadOutputError('Groq\'s answer was cut off (length).');
      if (c?.finish_reason === 'content_filter') throw BadOutputError('Groq filtered the answer (content_filter).');
      const text = c?.message?.content ?? '';
      if (!text.trim()) throw BadOutputError('Groq returned no text.');
      return { text: extractJson(text), units: { tokensIn: r.usage?.prompt_tokens ?? 0, tokensOut: r.usage?.completion_tokens ?? 0 } };
    },
    test: testKey,
  };
}

interface TranscriptionResponse { duration?: number; words?: { word: string; start: number; end: number }[] }

export function groqWhisperAdapter(model = providerDef('groq-whisper')!.model): LiveAdapter {
  return {
    async transcribe(input, key, signal) {
      const { samples, sampleRate } = decodeWav(input.wav);
      const durationS = samples.length / sampleRate;
      if (!scriptWords(input.text).length) return { data: { words: [] }, units: { minutes: input.durationMs / 60_000 } };
      const upload = encodeWav16(resampleLinear(samples, sampleRate, WHISPER_RATE), WHISPER_RATE);

      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(upload)], { type: 'audio/wav' }), 'voice.wav');
      form.append('model', model);
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'word');
      form.append('language', input.language);
      form.append('temperature', '0');

      const r = await vendorJson<TranscriptionResponse>(VENDOR, `${config.GROQ_BASE_URL}/audio/transcriptions`, { method: 'POST', headers: auth(key), body: form }, signal);
      const chunks: AsrChunk[] = (r.words ?? []).map((w) => ({ text: w.word, timestamp: [w.start, w.end] }));
      if (!chunks.length) throw BadOutputError('Groq Whisper returned no word timings.');
      return {
        data: { words: alignScript(input.text, chunks, durationS, frameEnergy(samples, sampleRate)) },
        // Groq bills audio by the second; the catalogue prices transcription per minute.
        units: { minutes: (r.duration ?? durationS) / 60 },
      };
    },
    /**
     * docs/38 §3.2: plain recognition for the Clip finder. Groq takes at most 25 MB per request, so the audio goes up in
     * 10-minute windows of 16 kHz mono WAV (~19 MB each) and the word times are offset back into the source.
     */
    async asr(input, key, signal) {
      const { samples, sampleRate } = decodeWav(input.wav);
      const audio = sampleRate === WHISPER_RATE ? samples : resampleLinear(samples, sampleRate, WHISPER_RATE);
      const windowS = 600;
      const words: { w: string; s: number; e: number }[] = [];
      let billedS = 0;
      for (let at = 0; at * WHISPER_RATE < audio.length; at += windowS) {
        const piece = audio.subarray(at * WHISPER_RATE, Math.min(audio.length, (at + windowS) * WHISPER_RATE));
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(encodeWav16(piece, WHISPER_RATE))], { type: 'audio/wav' }), 'source.wav');
        form.append('model', model);
        form.append('response_format', 'verbose_json');
        form.append('timestamp_granularities[]', 'word');
        if (input.language) form.append('language', input.language);
        form.append('temperature', '0');
        const r = await vendorJson<TranscriptionResponse>(VENDOR, `${config.GROQ_BASE_URL}/audio/transcriptions`, { method: 'POST', headers: auth(key), body: form }, signal);
        billedS += r.duration ?? piece.length / WHISPER_RATE;
        for (const w of r.words ?? []) {
          const t = w.word.trim();
          if (t) words.push({ w: t, s: Math.round((at + w.start) * 1000) / 1000, e: Math.round((at + Math.max(w.start + 0.05, w.end)) * 1000) / 1000 });
        }
      }
      return { data: { words, text: words.map((w) => w.w).join(' ') }, units: { minutes: billedS / 60 } };
    },
    test: testKey,
  };
}
