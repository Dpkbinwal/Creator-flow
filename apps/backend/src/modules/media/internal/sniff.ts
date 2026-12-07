// Upload type check by file signature (docs/29 B8). The Content-Type header is the client's claim; FFmpeg and
// Chromium later open these files, so the bytes must really be the media family the header says (no HLS playlists,
// HTML or scripts disguised as video).
import { Readable } from 'stream';

const ascii = (b: Buffer, at: number, s: string) => b.length >= at + s.length && b.toString('latin1', at, at + s.length) === s;
const ISO_BOXES = ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'];

/** Does the start of the file match the claimed upload type? */
export function matchesMime(head: Buffer, mime: string): boolean {
  switch (mime) {
    case 'image/png': return head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/jpeg': return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case 'image/webp': return ascii(head, 0, 'RIFF') && ascii(head, 8, 'WEBP');
    case 'audio/wav': case 'audio/x-wav': return ascii(head, 0, 'RIFF') && ascii(head, 8, 'WAVE');
    case 'audio/mpeg': return ascii(head, 0, 'ID3') || (head.length >= 2 && head[0] === 0xff && (head[1]! & 0xe0) === 0xe0);
    case 'video/mp4': case 'video/quicktime': case 'audio/mp4': return ISO_BOXES.some((b) => ascii(head, 4, b));
    default: return false;
  }
}

/**
 * Reads the first `n` bytes of a stream without losing them: returns them plus a stream that replays them followed
 * by the rest, so the upload can still be streamed to storage.
 */
export async function peek(stream: Readable, n = 16): Promise<{ head: Buffer; stream: Readable }> {
  const it = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const chunks: Buffer[] = [];
  let len = 0;
  let done = false;
  while (len < n) {
    const r = await it.next();
    if (r.done) { done = true; break; }
    const c = Buffer.isBuffer(r.value) ? r.value : Buffer.from(r.value);
    chunks.push(c);
    len += c.length;
  }
  const first = Buffer.concat(chunks);
  async function* replay() {
    if (first.length) yield first;
    if (done) return;
    for (let r = await it.next(); !r.done; r = await it.next()) yield r.value;
  }
  return { head: first.subarray(0, n), stream: Readable.from(replay(), { objectMode: false }) };
}
