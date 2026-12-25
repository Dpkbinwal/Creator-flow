import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { createReadStream, createWriteStream, promises as fsp } from 'fs';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { config, s3ForcePathStyle } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';

export type MediaKind = 'audio' | 'timings' | 'preview' | 'image' | 'clip' | 'motion_html' | 'upload' | 'render' | 'thumbnail' | 'export';
export const MEDIA_KINDS: readonly MediaKind[] = ['audio', 'timings', 'preview', 'image', 'clip', 'motion_html', 'upload', 'render', 'thumbnail', 'export'];

export interface PutMediaInput {
  workspaceId: string;
  projectId?: string | null;
  /** docs/23: the video this file belongs to (null for workspace uploads and voice previews). */
  videoId?: string | null;
  runId?: string | null;
  kind: MediaKind;
  body: Buffer;
  mime: string;
  durationMs?: number | null;
  providerId?: string | null;
  licence?: string | null;
  idempotencyKey: string;
}

export interface PutMediaResult {
  id: string;
  storageKey: string;
  sha256: string;
  bytes: number;
}

const EXT_BY_MIME: Record<string, string> = {
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
  'audio/ogg': 'ogg', 'audio/webm': 'weba', 'audio/flac': 'flac',
  'application/json': 'json', 'text/html': 'html', 'text/plain': 'txt', 'text/vtt': 'vtt', 'application/x-subrip': 'srt',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'application/pdf': 'pdf', 'application/zip': 'zip',
};
const extFor = (mime: string) => EXT_BY_MIME[mime.split(';')[0].trim().toLowerCase()] ?? 'bin';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unavailable = () => new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Media storage is unavailable. Try again shortly.');

/** HTTP status of an S3 SDK error, or undefined for network-level failures (refused, reset, timeout). */
const s3Status = (err: unknown): number | undefined => (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
const isNotFound = (err: unknown) => {
  const name = (err as { name?: string })?.name;
  return name === 'NotFound' || name === 'NoSuchKey' || name === 'NoSuchBucket' || s3Status(err) === 404;
};

/**
 * Media storage (docs/07 §1 media, docs/08 media_assets): content-addressed objects in S3-compatible storage
 * (RustFS locally, R2 later) plus a media_assets row per logical asset. Objects are private; the UI reaches them
 * through short-lived signed URLs (docs/11) via the stable `/api/v1/media/:id/file` redirect.
 */
@Injectable()
export class MediaService implements OnModuleInit, OnModuleDestroy {
  private readonly s3: S3Client;
  private readonly signer: S3Client;
  private readonly previewSigner: S3Client;
  private bucketReady: Promise<void> | null = null;

  constructor(private readonly prisma: PrismaService) {
    const base = {
      region: config.S3_REGION,
      forcePathStyle: s3ForcePathStyle,
      credentials: { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY },
      // Fail fast when storage is down instead of hanging a request or a worker job.
      maxAttempts: 2,
      requestHandler: { connectionTimeout: 3_000, requestTimeout: 60_000 },
    };
    this.s3 = new S3Client({ ...base, endpoint: config.S3_ENDPOINT });
    // Signing is offline; sign against the host the browser can reach when it differs from the internal one.
    this.signer = config.S3_PUBLIC_ENDPOINT ? new S3Client({ ...base, endpoint: config.S3_PUBLIC_ENDPOINT }) : this.s3;
    // FR-MOT-04: Motion previews are signed for their own origin (it reaches the same storage).
    this.previewSigner = config.MOTION_PREVIEW_ORIGIN ? new S3Client({ ...base, endpoint: config.MOTION_PREVIEW_ORIGIN }) : this.signer;
  }

  /** Best effort: make sure the bucket exists at startup. Storage being down must never stop the process. */
  async onModuleInit() {
    await this.ensureBucket().catch((err) => logger.warn({ err: String(err) }, 'media: object storage not reachable at startup; will retry on first use'));
  }

  onModuleDestroy() {
    this.s3.destroy();
    if (this.signer !== this.s3) this.signer.destroy();
  }

  /**
   * Stores bytes and registers a media_assets row. Idempotent: the same idempotencyKey returns the existing asset
   * (no second upload). Key layout: `ws/<workspaceId>/<kind>/<sha256>.<ext>` (content-addressed, so identical bytes
   * in one workspace share one object).
   */
  async put(input: PutMediaInput): Promise<PutMediaResult> {
    if (!input.idempotencyKey) throw Errors.validation({ idempotencyKey: 'required' });
    if (!MEDIA_KINDS.includes(input.kind)) throw Errors.validation({ kind: `must be one of ${MEDIA_KINDS.join(', ')}` });
    if (!Buffer.isBuffer(input.body)) throw Errors.validation({ body: 'must be a Buffer' });

    const existing = await this.prisma.mediaAsset.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) return this.reuse(existing, input.workspaceId);

    const sha256 = createHash('sha256').update(input.body).digest('hex');
    const storageKey = `ws/${input.workspaceId}/${input.kind}/${sha256}.${extFor(input.mime)}`;
    await this.upload(storageKey, input.body, input.mime);
    return this.register(input, storageKey, sha256, input.body.length);
  }

  /**
   * docs/29 §7 V12: {@link put} from a file on disk, streamed (hashed in one pass, then uploaded from the file), so a
   * rendered video never has to sit in memory. Same idempotency and content addressing as put().
   */
  async putFile(input: Omit<PutMediaInput, 'body'> & { file: string }): Promise<PutMediaResult> {
    if (!input.idempotencyKey) throw Errors.validation({ idempotencyKey: 'required' });
    if (!MEDIA_KINDS.includes(input.kind)) throw Errors.validation({ kind: `must be one of ${MEDIA_KINDS.join(', ')}` });
    const existing = await this.prisma.mediaAsset.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) return this.reuse(existing, input.workspaceId);

    const hash = createHash('sha256');
    let bytes = 0;
    await pipeline(createReadStream(input.file), new Transform({ transform(chunk: Buffer, _e, cb) { hash.update(chunk); bytes += chunk.length; cb(); } }));
    const sha256 = hash.digest('hex');
    const storageKey = `ws/${input.workspaceId}/${input.kind}/${sha256}.${extFor(input.mime)}`;
    await this.ensureBucket();
    try {
      const head = await this.s3.send(new HeadObjectCommand({ Bucket: config.S3_BUCKET, Key: storageKey })).catch((err) => {
        if (isNotFound(err)) return null;
        throw err;
      });
      if (!head || head.ContentLength !== bytes) {
        await this.s3.send(new PutObjectCommand({ Bucket: config.S3_BUCKET, Key: storageKey, Body: createReadStream(input.file), ContentType: input.mime, ContentLength: bytes }));
      }
    } catch (err) {
      throw this.mapError(err, 'Media bucket');
    }
    return this.register(input, storageKey, sha256, bytes);
  }

  /** docs/29 §7 V12: streams a stored file to `file` on disk (for FFmpeg), never buffering it whole. */
  async downloadToFile(assetId: string, file: string): Promise<{ bytes: number; mime: string }> {
    const asset = await this.find(assetId);
    if (!asset) throw Errors.notFound('Media asset');
    await this.ensureBucket();
    try {
      const out = await this.s3.send(new GetObjectCommand({ Bucket: config.S3_BUCKET, Key: asset.storageKey }));
      if (!out.Body) throw Errors.notFound('Media file');
      await pipeline(out.Body as Readable, createWriteStream(file));
      return { bytes: asset.bytes, mime: asset.mime };
    } catch (err) {
      throw this.mapError(err, 'Media file');
    }
  }

  // ───────── scratch objects (docs/29 §7 V2): working files shared between processes, not media assets ─────────
  // Kept under `scratch/`, never registered in media_assets, removed by their owner when done and swept by age.

  private scratchKey(key: string): string {
    if (!/^[\w./-]+$/.test(key) || key.includes('..')) throw new Error(`Bad scratch key ${key}`);
    return `scratch/${key}`;
  }

  async putScratchFile(key: string, file: string, mime = 'application/octet-stream'): Promise<void> {
    await this.ensureBucket();
    const { size } = await fsp.stat(file);
    try {
      await this.s3.send(new PutObjectCommand({ Bucket: config.S3_BUCKET, Key: this.scratchKey(key), Body: createReadStream(file), ContentType: mime, ContentLength: size }));
    } catch (err) {
      throw this.mapError(err, 'Scratch storage');
    }
  }

  async putScratch(key: string, body: Buffer, mime = 'application/json'): Promise<void> {
    await this.ensureBucket();
    try {
      await this.s3.send(new PutObjectCommand({ Bucket: config.S3_BUCKET, Key: this.scratchKey(key), Body: body, ContentType: mime, ContentLength: body.length }));
    } catch (err) {
      throw this.mapError(err, 'Scratch storage');
    }
  }

  /** The object's bytes, or null when it does not exist. */
  async getScratch(key: string): Promise<Buffer | null> {
    await this.ensureBucket();
    try {
      const out = await this.s3.send(new GetObjectCommand({ Bucket: config.S3_BUCKET, Key: this.scratchKey(key) }));
      return out.Body ? Buffer.from(await out.Body.transformToByteArray()) : null;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw this.mapError(err, 'Scratch storage');
    }
  }

  async getScratchToFile(key: string, file: string): Promise<void> {
    await this.ensureBucket();
    try {
      const out = await this.s3.send(new GetObjectCommand({ Bucket: config.S3_BUCKET, Key: this.scratchKey(key) }));
      if (!out.Body) throw Errors.notFound('Scratch file');
      await pipeline(out.Body as Readable, createWriteStream(file));
    } catch (err) {
      throw this.mapError(err, 'Scratch file');
    }
  }

  /** Deletes every scratch object under `prefix` (or, with `olderThan`, only those last written before it). */
  async deleteScratch(prefix: string, olderThan?: Date): Promise<number> {
    await this.ensureBucket();
    const base = this.scratchKey(prefix);
    let removed = 0;
    let token: string | undefined;
    do {
      const page = await this.s3.send(new ListObjectsV2Command({ Bucket: config.S3_BUCKET, Prefix: base, ContinuationToken: token }));
      const keys = (page.Contents ?? []).filter((o) => o.Key && (!olderThan || (o.LastModified && o.LastModified < olderThan))).map((o) => ({ Key: o.Key! }));
      if (keys.length) {
        await this.s3.send(new DeleteObjectsCommand({ Bucket: config.S3_BUCKET, Delete: { Objects: keys, Quiet: true } }));
        removed += keys.length;
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return removed;
  }

  /** Registers the media_assets row for an object already in storage (the tail of put / putFile). */
  private async register(input: Omit<PutMediaInput, 'body'>, storageKey: string, sha256: string, bytes: number): Promise<PutMediaResult> {
    try {
      const row = await this.prisma.mediaAsset.create({
        data: {
          workspaceId: input.workspaceId,
          projectId: input.projectId ?? null,
          videoId: input.videoId ?? null,
          runId: input.runId ?? null,
          kind: input.kind,
          storageKey,
          sha256,
          bytes,
          mime: input.mime,
          durationMs: input.durationMs == null ? null : Math.round(input.durationMs),
          providerId: input.providerId ?? null,
          licence: input.licence ?? null,
          idempotencyKey: input.idempotencyKey,
        },
      });
      return { id: row.id, storageKey: row.storageKey, sha256: row.sha256, bytes: row.bytes };
    } catch (err) {
      // Lost a race with a concurrent put using the same key: return the winner (the object is identical or harmless).
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const winner = await this.prisma.mediaAsset.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
        if (winner) return this.reuse(winner, input.workspaceId);
      }
      throw err;
    }
  }

  async getBuffer(assetId: string): Promise<Buffer> {
    const asset = await this.find(assetId);
    if (!asset) throw Errors.notFound('Media asset');
    await this.ensureBucket();
    try {
      const out = await this.s3.send(new GetObjectCommand({ Bucket: config.S3_BUCKET, Key: asset.storageKey }));
      if (!out.Body) throw Errors.notFound('Media file');
      return Buffer.from(await out.Body.transformToByteArray());
    } catch (err) {
      throw this.mapError(err, 'Media file');
    }
  }

  /** A short-lived signed GET URL (docs/11). Default 300 s. `download` makes the browser save it under that file name. */
  async signedUrl(assetId: string, ttlSeconds: number = config.MEDIA_URL_TTL_S, download?: string, opts: { preview?: boolean } = {}): Promise<string> {
    const asset = await this.find(assetId);
    if (!asset) throw Errors.notFound('Media asset');
    const expiresIn = Math.max(1, Math.min(Math.round(ttlSeconds), 7 * 24 * 3600));
    const filename = download?.replace(/[^\w.\- ]/g, '_');
    return getSignedUrl(
      opts.preview ? this.previewSigner : this.signer,
      new GetObjectCommand({
        Bucket: config.S3_BUCKET, Key: asset.storageKey, ResponseContentType: asset.mime,
        ...(filename ? { ResponseContentDisposition: `attachment; filename="${filename}"` } : {}),
      }),
      { expiresIn },
    );
  }

  /**
   * A user upload (FR-MED-02), streamed straight to storage: hashed on the way, size-checked against the declared
   * Content-Length (a mismatch deletes the object), then registered as a `upload` asset with its checksum.
   */
  async putStream(input: { workspaceId: string; projectId?: string | null; mime: string; bytes: number; name: string; stream: Readable; idempotencyKey: string }): Promise<PutMediaResult> {
    await this.ensureBucket();
    const storageKey = `ws/${input.workspaceId}/upload/${randomUUID()}.${extFor(input.mime)}`;
    const hash = createHash('sha256');
    let seen = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        seen += chunk.length;
        if (seen > input.bytes) return cb(new Error('The upload is larger than its declared size'));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    input.stream.on('error', (e) => counter.destroy(e));
    input.stream.pipe(counter);
    try {
      await this.s3.send(new PutObjectCommand({ Bucket: config.S3_BUCKET, Key: storageKey, Body: counter, ContentType: input.mime, ContentLength: input.bytes }));
    } catch (err) {
      await this.s3.send(new DeleteObjectCommand({ Bucket: config.S3_BUCKET, Key: storageKey })).catch(() => {});
      if ((err as Error).message?.includes('declared size')) throw Errors.validation({ body: 'The upload is larger than its declared size' });
      throw this.mapError(err, 'Media bucket');
    }
    if (seen !== input.bytes) {
      await this.s3.send(new DeleteObjectCommand({ Bucket: config.S3_BUCKET, Key: storageKey })).catch(() => {});
      throw Errors.validation({ body: `Received ${seen} bytes, expected ${input.bytes}` });
    }
    const row = await this.prisma.mediaAsset.create({
      data: { workspaceId: input.workspaceId, projectId: input.projectId ?? null, kind: 'upload', storageKey, sha256: hash.digest('hex'), bytes: seen, mime: input.mime, name: input.name, idempotencyKey: input.idempotencyKey },
    });
    return { id: row.id, storageKey: row.storageKey, sha256: row.sha256, bytes: row.bytes };
  }

  /** Stable same-origin URL the UI can embed; the controller redirects it to a fresh signed URL. */
  fileUrl(assetId: string): string {
    return `/api/v1/media/${assetId}/file`;
  }

  /** The asset if it exists and belongs to this workspace, else null (cross-workspace reads look like 404s). */
  async findInWorkspace(assetId: string, workspaceId: string) {
    const asset = await this.find(assetId);
    return asset && asset.workspaceId === workspaceId ? asset : null;
  }

  // ---------- internals ----------

  private find(assetId: string) {
    if (typeof assetId !== 'string' || !UUID.test(assetId)) return Promise.resolve(null);
    return this.prisma.mediaAsset.findUnique({ where: { id: assetId } });
  }

  private reuse(row: { id: string; workspaceId: string; storageKey: string; sha256: string; bytes: number }, workspaceId: string): PutMediaResult {
    // Idempotency keys are global; never hand one workspace another workspace's asset.
    if (row.workspaceId !== workspaceId) throw Errors.conflict('This idempotency key is already used by another asset.');
    return { id: row.id, storageKey: row.storageKey, sha256: row.sha256, bytes: row.bytes };
  }

  private async upload(key: string, body: Buffer, mime: string) {
    await this.ensureBucket();
    try {
      // Content-addressed: if these exact bytes are already stored, skip the upload.
      const head = await this.s3.send(new HeadObjectCommand({ Bucket: config.S3_BUCKET, Key: key })).catch((err) => {
        if (isNotFound(err)) return null;
        throw err;
      });
      if (head && head.ContentLength === body.length) return;
      await this.s3.send(
        new PutObjectCommand({ Bucket: config.S3_BUCKET, Key: key, Body: body, ContentType: mime, ContentLength: body.length }),
      );
    } catch (err) {
      throw this.mapError(err, 'Media bucket');
    }
  }

  /** Creates the bucket if missing (Compose normally does). Cached once it succeeds; retried after a failure. */
  private ensureBucket(): Promise<void> {
    if (!this.bucketReady) {
      this.bucketReady = (async () => {
        try {
          await this.s3.send(new HeadBucketCommand({ Bucket: config.S3_BUCKET }));
        } catch (err) {
          if (!isNotFound(err)) throw this.mapError(err, 'Media bucket');
          try {
            await this.s3.send(new CreateBucketCommand({ Bucket: config.S3_BUCKET }));
            logger.info({ bucket: config.S3_BUCKET }, 'media: created bucket');
          } catch (e) {
            const name = (e as { name?: string })?.name;
            if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw this.mapError(e, 'Media bucket');
          }
        }
      })().catch((err) => {
        this.bucketReady = null;
        throw err;
      });
    }
    return this.bucketReady;
  }

  private mapError(err: unknown, what: string): Error {
    if (err instanceof AppError) return err;
    if (isNotFound(err)) return Errors.notFound(what);
    const status = s3Status(err);
    if (status === undefined || status >= 500 || status === 429) {
      logger.warn({ err: String(err), status }, 'media: object storage error');
      return unavailable();
    }
    return err instanceof Error ? err : new Error(String(err));
  }

  /**
   * docs/35 G33: what still points at an asset (scenes, renders, voice tracks, posts, brand kits…). Delete is refused
   * while anything does; archive is always allowed.
   */
  async usage(assetId: string): Promise<{ what: string; count: number }[]> {
    const rows = await this.prisma.$queryRaw<{ what: string; n: number }[]>`
      SELECT what, count(*)::int AS n FROM (
        SELECT 'a scene' AS what FROM scenes WHERE asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a storyboard character' FROM storyboards WHERE character_ref_asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a render' FROM media_versions WHERE asset_id = ${assetId}::uuid OR thumb_asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a voice-over' FROM voice_tracks WHERE audio_asset_id = ${assetId}::uuid OR timings_asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a Motion scene' FROM motion_versions WHERE html_asset_id = ${assetId}::uuid OR preview_asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a post cover' FROM posts WHERE cover_asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a brand kit logo' FROM brand_kits WHERE logo_asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a scene library entry' FROM scene_entities WHERE reference_asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a style' FROM style_references WHERE asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a style' FROM style_packs WHERE character_sheet_asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a style score' FROM style_scores WHERE render_asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a client export' FROM client_offboardings WHERE export_asset_id = ${assetId}::uuid
        UNION ALL SELECT 'a Clip finder video' FROM source_videos WHERE asset_id = ${assetId}::uuid
      ) u GROUP BY what ORDER BY what`;
    return rows.map((r) => ({ what: r.what, count: r.n }));
  }

  /**
   * Client offboarding / retention (NFR-PRV-03/04): deletes stored objects whose asset rows are gone. Keys are
   * content-addressed, so another asset (another client's, the same file) may still use a key: only keys that no
   * remaining row of this workspace references are removed. Only this workspace's prefix is ever touched.
   * Returns how many objects were removed. Safe to repeat.
   */
  async deleteUnreferencedObjects(workspaceId: string, keys: string[]): Promise<number> {
    if (!/^[0-9a-f-]{36}$/.test(workspaceId)) throw new Error('bad workspace id');
    const prefix = `ws/${workspaceId}/`;
    const candidates = [...new Set(keys.filter((k) => k.startsWith(prefix)))];
    if (!candidates.length) return 0;
    const still = new Set((await this.prisma.mediaAsset.findMany({ where: { workspaceId, storageKey: { in: candidates } }, select: { storageKey: true } })).map((r) => r.storageKey));
    const gone = candidates.filter((k) => !still.has(k));
    for (let i = 0; i < gone.length; i += 1000) {
      const batch = gone.slice(i, i + 1000);
      await this.s3.send(new DeleteObjectsCommand({ Bucket: config.S3_BUCKET, Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true } }));
    }
    return gone.length;
  }

  /**
   * Retention purge (ADR-010): deletes every stored object of a workspace (keys are always under ws/<workspaceId>/).
   * Returns how many objects were removed. Safe to repeat.
   */
  async deleteWorkspaceObjects(workspaceId: string): Promise<number> {
    if (!/^[0-9a-f-]{36}$/.test(workspaceId)) throw new Error('bad workspace id');
    const prefix = `ws/${workspaceId}/`;
    let removed = 0;
    let token: string | undefined;
    do {
      const page = await this.s3.send(new ListObjectsV2Command({ Bucket: config.S3_BUCKET, Prefix: prefix, ContinuationToken: token, MaxKeys: 1000 }));
      const keys = (page.Contents ?? []).map((o) => o.Key!).filter((k) => k.startsWith(prefix));
      if (keys.length) {
        await this.s3.send(new DeleteObjectsCommand({ Bucket: config.S3_BUCKET, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }));
        removed += keys.length;
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return removed;
  }

}
