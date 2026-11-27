# Spike S6: voice alignment

Checks that Kokoro TTS + Whisper word timings are accurate enough for captions and Motion sync (criterion: drift < 100 ms over 60 s).

```bash
cd spikes/s6-voice-alignment
pnpm align            # reuses cached TTS; FRESH=1 pnpm align regenerates the voice
```

The first run downloads the Kokoro-82M and Whisper-base ONNX models. Outputs are `REPORT.md` and `voiceover.wav` (listen to it).

Everything runs in Node (kokoro-js + transformers.js on onnxruntime), with no Python and no system installs. The production design may still use whisper.cpp; the timing method carries over.

**Method:** each sentence is generated separately and joined with known gaps, which gives exact ground-truth onsets. Whisper word timestamps are then compared with them, before and after **onset snapping** (moving a word's start out of silence to the first frame with speech energy).
