import { UnrecoverableError } from 'bullmq';

import { logger } from '../utils/logger.js';
import { findScanById, updateScanStatus, upsertScanStage } from '../db/repositories/scanRepository.js';
import { findRepositoryById } from '../db/repositories/repositoryRepository.js';
import { upsertCodeChunks } from '../db/repositories/codeChunkRepository.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import { chunkRepository, type CodeChunk } from './codeChunker.js';
import { embedBatch } from './embeddingClient.js';
import { IntegrationNotConfiguredError } from '../utils/errors.js';
import type { EmbeddingJobData } from '../queues/definitions.js';
import type { ScanStage } from '../types/domain.js';

/**
 * Embedding / Repository-Intelligence stage of the Aegis pipeline.
 *
 * Responsibilities (real, not mocked):
 *  1. Re-read the same on-disk repository snapshot the ANALYSIS stage used
 *     (`scan_stages.INGESTION.metadata.localSnapshotPath` — the snapshot is
 *     retained on local disk across all three stages of a single scan run;
 *     see docs/DECISIONS.md for the lifecycle of this directory).
 *  2. Chunk the repository into embeddable units (`codeChunker.ts`).
 *  3. Call the OpenAI embeddings API in batches (`embeddingClient.ts`) — if
 *     `OPENAI_API_KEY` is not configured, this throws
 *     `IntegrationNotConfiguredError` immediately and the stage is marked
 *     `failed` with a clear 503-equivalent reason, never a fabricated
 *     "success" with zero vectors.
 *  4. Persist embedded chunks into `code_chunks` (pgvector), keyed so
 *     re-scanning unchanged files updates in place rather than duplicating.
 *  5. Mark the EMBEDDING stage + overall scan `completed` and publish
 *     `EMBEDDING_STARTED` / `EMBEDDING_COMPLETED` (or `SCAN_FAILED`) events.
 *
 * Note: AI remediation (`aegis-ai-remediation`) is NOT automatically
 * enqueued here. Per the existing `POST /api/findings/:id/remediate` route,
 * remediation is a user-triggered, per-finding action (a user reviews
 * findings and chooses which ones to send to the GenAI agent), not an
 * automatic blanket step run against every finding in a scan. So once
 * embedding succeeds, the core automatic scan pipeline
 * (ingest -> analyze -> embed) is complete and the scan is marked
 * `completed` — the RAG index built here is exactly what the later
 * user-triggered AI remediation step will query for context.
 */

export interface EmbeddingResultSummary {
  chunkCount: number;
  embeddedCount: number;
}

// OpenAI's embeddings endpoint accepts many inputs per call; batching keeps
// request count (and therefore latency/rate-limit exposure) low while
// staying well under typical payload-size limits.
const EMBEDDING_BATCH_SIZE = 64;

function extractLocalSnapshotPath(stages: ScanStage[]): string | null {
  const ingestion = stages.find((s) => s.name === 'INGESTION');
  const path = ingestion?.metadata?.localSnapshotPath;
  return typeof path === 'string' ? path : null;
}

async function embedChunksInBatches(
  chunks: CodeChunk[],
  onProgress: (embeddedCount: number, total: number) => Promise<void>
): Promise<number[][]> {
  const allEmbeddings: number[][] = [];
  for (let i = 0; i < chunks.length; i += EMBEDDING_BATCH_SIZE) {
    const batch = chunks.slice(i, i + EMBEDDING_BATCH_SIZE);
    const vectors = await embedBatch(batch.map((c) => c.content));
    allEmbeddings.push(...vectors);
    await onProgress(allEmbeddings.length, chunks.length);
  }
  return allEmbeddings;
}

export async function processEmbeddingJob(data: EmbeddingJobData): Promise<EmbeddingResultSummary> {
  const { scanId, repositoryId } = data;

  const scan = await findScanById(scanId);
  if (!scan) {
    throw new UnrecoverableError(`Scan ${scanId} not found — cannot process embedding job`);
  }

  const repository = await findRepositoryById(repositoryId);
  if (!repository) {
    throw new UnrecoverableError(`Repository ${repositoryId} not found — cannot process embedding job`);
  }

  const repoPath = extractLocalSnapshotPath(scan.stages);
  if (!repoPath) {
    const message =
      `No local snapshot path recorded for scan ${scanId} (missing scan_stages.INGESTION.metadata.localSnapshotPath). ` +
      'The ingestion stage must complete successfully before embedding can run.';
    throw new UnrecoverableError(message);
  }

  await upsertScanStage(scanId, 'EMBEDDING', { status: 'running', progress: 0, started: true });
  await publishScanEvent('EMBEDDING_STARTED', scanId, repositoryId, { repoPath });

  try {
    logger.info({ scanId, repositoryId, repoPath }, 'Chunking repository for embeddings');
    const chunks = await chunkRepository(repoPath);
    await upsertScanStage(scanId, 'EMBEDDING', {
      progress: 10,
      message: `Chunked repository into ${chunks.length} embeddable units`,
    });

    if (chunks.length === 0) {
      await upsertScanStage(scanId, 'EMBEDDING', {
        status: 'completed',
        progress: 100,
        message: 'No chunkable source files found — nothing to embed',
        finished: true,
      });
      await updateScanStatus(scanId, 'completed', { finished: true });
      await publishScanEvent('EMBEDDING_COMPLETED', scanId, repositoryId, { chunkCount: 0 });
      await publishScanEvent('SCAN_COMPLETED', scanId, repositoryId, {});
      return { chunkCount: 0, embeddedCount: 0 };
    }

    logger.info({ scanId, repositoryId, chunkCount: chunks.length }, 'Requesting embeddings from OpenAI');
    const embeddings = await embedChunksInBatches(chunks, async (embeddedCount, total) => {
      const progress = 10 + Math.round((embeddedCount / total) * 70); // 10..80
      await upsertScanStage(scanId, 'EMBEDDING', {
        progress,
        message: `Embedded ${embeddedCount}/${total} chunks`,
      });
    });

    await upsertScanStage(scanId, 'EMBEDDING', { progress: 85, message: 'Persisting embeddings' });

    const persistedCount = await upsertCodeChunks(
      chunks.map((chunk, i) => ({
        repositoryId,
        scanId,
        filePath: chunk.filePath,
        symbolName: chunk.symbolName,
        symbolKind: chunk.symbolKind,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        content: chunk.content,
        contentHash: chunk.contentHash,
        embedding: embeddings[i],
      }))
    );

    await upsertScanStage(scanId, 'EMBEDDING', {
      status: 'completed',
      progress: 100,
      message: `Embedded and persisted ${persistedCount} code chunks`,
      finished: true,
    });
    await updateScanStatus(scanId, 'completed', { finished: true });
    await publishScanEvent('EMBEDDING_COMPLETED', scanId, repositoryId, { chunkCount: persistedCount });
    await publishScanEvent('SCAN_COMPLETED', scanId, repositoryId, {});

    logger.info({ scanId, repositoryId, chunkCount: persistedCount }, 'Embedding stage completed');

    return { chunkCount: chunks.length, embeddedCount: persistedCount };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, scanId, repositoryId }, 'Embedding stage failed');
    await upsertScanStage(scanId, 'EMBEDDING', { status: 'failed', message, finished: true });
    await updateScanStatus(scanId, 'failed', { errorMessage: message, finished: true });
    await publishScanEvent('SCAN_FAILED', scanId, repositoryId, { stage: 'EMBEDDING', reason: message });

    if (err instanceof IntegrationNotConfiguredError || err instanceof UnrecoverableError) {
      throw err;
    }
    // Transient errors (OpenAI rate limit, network blip) are rethrown as-is
    // so BullMQ's configured exponential-backoff retry (3 attempts) gets a
    // chance to succeed on a later attempt.
    throw err;
  }
}
