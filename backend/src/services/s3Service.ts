import fs from 'fs';
import { Readable } from 'stream';

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { config, isAwsS3Configured } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { IntegrationNotConfiguredError } from '../utils/errors.js';

/**
 * Real (not mocked) AWS S3 integration for Aegis snapshot/artifact storage.
 *
 * Used by the ingestion stage to durably archive the extracted repository
 * snapshot tarball (so a scan's exact source tree survives beyond the
 * ephemeral local `SANDBOX_WORKDIR`, and so multiple worker instances could
 * in principle share snapshots in a horizontally-scaled deployment — the
 * local-disk path is fine for a single-sandbox dev setup but is not a
 * durable, multi-instance-safe artifact store).
 *
 * Every exported function calls `assertAwsS3Configured()` first and throws
 * a real `IntegrationNotConfiguredError` (HTTP 503) if `AWS_REGION` /
 * `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_S3_BUCKET` are not
 * all set — this NEVER silently no-ops or fabricates a fake S3 key/URL.
 * Calling code (see `ingestionService.ts`) treats S3 upload as
 * best-effort-but-honest: if it's not configured, the snapshot simply stays
 * local-disk-only and that fact is logged, exactly as before this file
 * existed. If it IS configured, a real `PutObjectCommand` is issued against
 * a real S3-compatible endpoint and only a real, S3-returned success is
 * ever recorded in `scans.s3_snapshot_key`.
 */

let cachedClient: S3Client | null = null;

function assertAwsS3Configured(): void {
  if (!isAwsS3Configured()) {
    throw new IntegrationNotConfiguredError('AWS S3', [
      'AWS_REGION',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_S3_BUCKET',
    ]);
  }
}

/**
 * Lazily-constructed singleton S3 client (mirrors the lazy gRPC client
 * pattern in `grpc/engineClient.ts`). Supports S3-compatible endpoints
 * (e.g. MinIO, Cloudflare R2, LocalStack) via the optional
 * `AWS_S3_ENDPOINT`/`AWS_S3_FORCE_PATH_STYLE` config, in addition to real
 * AWS S3.
 */
function getS3Client(): S3Client {
  if (cachedClient) return cachedClient;

  assertAwsS3Configured();

  cachedClient = new S3Client({
    region: config.AWS_REGION,
    credentials: {
      accessKeyId: config.AWS_ACCESS_KEY_ID,
      secretAccessKey: config.AWS_SECRET_ACCESS_KEY,
    },
    ...(config.AWS_S3_ENDPOINT ? { endpoint: config.AWS_S3_ENDPOINT } : {}),
    forcePathStyle: config.AWS_S3_FORCE_PATH_STYLE,
  });
  logger.info({ region: config.AWS_REGION, bucket: config.AWS_S3_BUCKET }, 'S3 client created (lazy singleton)');
  return cachedClient;
}

/**
 * Verifies the configured bucket is actually reachable with the configured
 * credentials — used by `/api/system/status` to report a genuine `up`/
 * `down`/`not_configured` tri-state for the S3 integration rather than just
 * "credentials look present". Never throws for a network/auth failure;
 * returns `false` so the caller can report `down` instead of crashing.
 */
export async function checkS3Connectivity(): Promise<'up' | 'down' | 'not_configured'> {
  if (!isAwsS3Configured()) return 'not_configured';
  try {
    const client = getS3Client();
    await client.send(new HeadBucketCommand({ Bucket: config.AWS_S3_BUCKET }));
    return 'up';
  } catch (err) {
    logger.error({ err }, 'S3 connectivity check failed');
    return 'down';
  }
}

export interface UploadSnapshotParams {
  scanId: string;
  repositoryId: string;
  /** Local path to the gzipped tarball to upload (already built by ingestionService.ts). */
  archivePath: string;
}

/**
 * Uploads a scan's repository snapshot tarball to S3 under a deterministic,
 * collision-free key: `snapshots/{repositoryId}/{scanId}/source.tar.gz`.
 * Returns the S3 object key on success. Throws `IntegrationNotConfiguredError`
 * if S3 is not configured — callers must catch this and fall back to
 * local-disk-only storage (never silently swallow it).
 */
export async function uploadSnapshotArchive(params: UploadSnapshotParams): Promise<string> {
  assertAwsS3Configured();
  const { scanId, repositoryId, archivePath } = params;
  const key = `snapshots/${repositoryId}/${scanId}/source.tar.gz`;

  const client = getS3Client();
  const body = fs.createReadStream(archivePath);
  const stat = await fs.promises.stat(archivePath);

  logger.info({ scanId, repositoryId, key, bytes: stat.size }, 'Uploading snapshot archive to S3');

  await client.send(
    new PutObjectCommand({
      Bucket: config.AWS_S3_BUCKET,
      Key: key,
      Body: body,
      ContentType: 'application/gzip',
      ContentLength: stat.size,
      Metadata: { scanId, repositoryId },
    })
  );

  logger.info({ scanId, repositoryId, key }, 'Snapshot archive uploaded to S3');
  return key;
}

/**
 * Generates a time-limited pre-signed GET URL for a previously-uploaded
 * snapshot archive (or any other S3 object key this project stores),
 * expiring after `AWS_PRESIGNED_URL_TTL_SECONDS` (default 900s / 15min).
 * Used by API routes that let an authenticated, ownership-verified caller
 * download a scan's archived snapshot without exposing S3 credentials to
 * the frontend and without proxying the (potentially large) file through
 * the Node backend itself.
 */
export async function getPresignedDownloadUrl(key: string): Promise<string> {
  assertAwsS3Configured();
  const client = getS3Client();
  const command = new GetObjectCommand({ Bucket: config.AWS_S3_BUCKET, Key: key });
  return getSignedUrl(client, command, { expiresIn: config.AWS_PRESIGNED_URL_TTL_SECONDS });
}

/**
 * Downloads an object's full body as a Buffer. Used sparingly (only for
 * small artifacts) — large snapshot tarballs should be streamed via
 * `getPresignedDownloadUrl()` instead of buffered in the Node process.
 */
export async function downloadObjectBuffer(key: string): Promise<Buffer> {
  assertAwsS3Configured();
  const client = getS3Client();
  const result = await client.send(new GetObjectCommand({ Bucket: config.AWS_S3_BUCKET, Key: key }));
  if (!result.Body) {
    throw new Error(`S3 object ${key} returned no body`);
  }
  const stream = result.Body as Readable;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Deletes an object. Used by retention/cleanup jobs (not yet scheduled —
 * tracked as a future enhancement in docs/PROGRESS.md) and available for
 * manual cleanup via a future admin endpoint.
 */
export async function deleteObject(key: string): Promise<void> {
  assertAwsS3Configured();
  const client = getS3Client();
  await client.send(new DeleteObjectCommand({ Bucket: config.AWS_S3_BUCKET, Key: key }));
  logger.info({ key }, 'S3 object deleted');
}
