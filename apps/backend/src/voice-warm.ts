// docs/29 §7 V13: download the local voice models (Kokoro TTS, Whisper) into HF_CACHE_DIR ahead of time.
//   pnpm --filter @cf/backend voice:warm
// The Docker build runs this so a new worker speaks its first voice-over without a ~400 MB download. It speaks one
// short English line and aligns it, which loads (and caches) both models, then exits.
import { shutdownVoiceEngines, voiceEngines } from './modules/ai-gateway/internal/engines/voice';

async function main() {
  const t0 = Date.now();
  const engine = voiceEngines('real');
  const signal = new AbortController().signal;
  const text = 'CreatorFlow voice check.';
  const speech = await engine.synthesize({ text, voice: 'af_heart', speed: 1, language: 'en' }, signal);
  const { words } = await engine.align({ wav: speech.wav, text, language: 'en' }, signal);
  console.log(`voice models ready in ${((Date.now() - t0) / 1000).toFixed(1)} s (${speech.durationMs} ms of speech, ${words.length} words aligned)`);
  await shutdownVoiceEngines();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
