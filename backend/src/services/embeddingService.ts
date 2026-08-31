import { UnrecoverableError } from 'bullmq';

import { logger } from '../utils/logger.js';
import { findScanById, updateScanStatus, upsertScanStage } from '../db/repositories/scanRepository.js';
import { findRepositoryById } from '../db/repositories/repositoryRepository.js';
import { upsertCodeChunks } from '../db/repositories/codeChunkRepository.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import { chunkRepository, type CodeChunk } from './codeChunker.js';
import { embedBatch } from './embeddingClient.js';
import { IntegrationNotConfiguredError } from '../utils/errors.js';
import { config, isOpenAiConfigured } from '../config/env.js';
import { aiRemediationQueue, type EmbeddingJobData } from '../queues/definitions.js';
import { listFindings } from '../db/repositories/findingRepository.js';
import {
  beginAutoRemediation,
  finalizeScanWithNoAutoRemediation,
  selectFindingsForAutoRemediation,
} from './pipelineOrchestrator.js';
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
 *  5. Decide whether to automatically continue the pipeline into
 *     AI_REMEDIATION: if the repository has `auto_remediate` enabled, select
 *     qualifying findings (severity/confidence thresholds + per-scan cap —
 *     see `pipelineOrchestrator.ts` for the full strategy) and enqueue one
 *     `aegis-ai-remediation` job per selected finding with `auto: true`. If
 *     auto-remediation is disabled, or zero findings from this scan qualify,
 *     the scan is marked `completed` immediately after embedding — exactly
 *     as before, just now via `finalizeScanWithNoAutoRemediation` so the
 *     AI_REMEDIATION/VALIDATION/PR_CREATION/COMPLETED stage rows are
 *     explicitly recorded as skipped rather than simply absent.
 *
 * Manual, per-finding remediation via `POST /api/findings/:id/remediate`
 * remains fully available regardless of these settings — this stage only
 * controls what happens *automatically* right after a scan's embedding
 * completes.
 */

export interface EmbeddingResultSummary {
  chunkCount: number;
  embeddedCount: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractLocalSnapshotPath(stages: ScanStage[]): string | null {
  const ingestion = stages.find((s) => s.name === 'INGESTION');
  const path = ingestion?.metadata?.localSnapshotPath;
  return typeof path === 'string' ? path : null;
}

/**
 * Embeds all chunks in small sequential batches, pacing requests with an
 * inter-batch delay (`EMBEDDING_BATCH_DELAY_MS`) so a full repository scan
 * stays under the embedding provider's per-minute request ceiling. Google's
 * Gemini free tier enforces exactly such a ceiling per-model
 * (~100 req/min); OpenAI's own limits are far higher, so a smaller batch
 * size + short delay costs negligible latency there while being the
 * difference between success and repeated 429s against Gemini. Both knobs
 * are configurable via `.env` (`EMBEDDING_BATCH_SIZE`,
 * `EMBEDDING_BATCH_DELAY_MS`) without a code change; `embedBatch()` itself
 * additionally retries a single 429 in-place, so this pacing is a
 * complementary, proactive layer rather than the only defense.
 */
async function embedChunksInBatches(
  chunks: CodeChunk[],
  onProgress: (embeddedCount: number, total: number) => Promise<void>
): Promise<number[][]> {
  const batchSize = config.EMBEDDING_BATCH_SIZE;
  const batchDelayMs = config.EMBEDDING_BATCH_DELAY_MS;
  const allEmbeddings: number[][] = [];
  for (let i = 0; i < chunks.length; i += batchSize) {
    if (i > 0 && batchDelayMs > 0) {
      await sleep(batchDelayMs);
    }
    const batch = chunks.slice(i, i + batchSize);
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
      await publishScanEvent('EMBEDDING_COMPLETED', scanId, repositoryId, { chunkCount: 0 });
      await maybeStartAutoRemediation(scanId, repositoryId);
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
    await publishScanEvent('EMBEDDING_COMPLETED', scanId, repositoryId, { chunkCount: persistedCount });

    logger.info({ scanId, repositoryId, chunkCount: persistedCount }, 'Embedding stage completed');

    await maybeStartAutoRemediation(scanId, repositoryId);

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

/**
 * Decides whether this scan's automatic pipeline should continue past
 * EMBEDDING into AI_REMEDIATION, and either kicks that off or finalizes the
 * scan as `completed` with an honest reason. See `pipelineOrchestrator.ts`
 * for the full selection strategy (severity/confidence thresholds, per-scan
 * cap). Never throws — a failure here (e.g. repository row vanished between
 * the top of this job and now) degrades to finalizing the scan without
 * auto-remediation rather than failing an otherwise-successful embedding
 * job.
 */
async function maybeStartAutoRemediation(scanId: string, repositoryId: string): Promise<void> {
  try {
    const repository = await findRepositoryById(repositoryId);
    if (!repository) {
      await finalizeScanWithNoAutoRemediation(scanId, repositoryId, 'Repository no longer exists');
      return;
    }

    if (!isOpenAiConfigured()) {
      await finalizeScanWithNoAutoRemediation(
        scanId,
        repositoryId,
        'GenAI remediation is not configured (OPENAI_API_KEY missing) — automatic remediation skipped. ' +
          'Findings can still be remediated manually once OpenAI/Gemini is configured.'
      );
      return;
    }

    if (!repository.autoRemediation.autoRemediate) {
      await finalizeScanWithNoAutoRemediation(
        scanId,
        repositoryId,
        'Automatic remediation is disabled for this repository — review findings and remediate manually.'
      );
      return;
    }

    const findings = await listFindings({ scanId, limit: 500 });
    const selected = selectFindingsForAutoRemediation(findings, repository.autoRemediation);

    if (selected.length === 0) {
      await finalizeScanWithNoAutoRemediation(
        scanId,
        repositoryId,
        `No findings met the automatic-remediation thresholds ` +
          `(min severity: ${repository.autoRemediation.autoRemediateMinSeverity}, ` +
          `min confidence: ${repository.autoRemediation.autoRemediateMinConfidence}).`
      );
      return;
    }

    await beginAutoRemediation(scanId, repositoryId, selected);
    for (const finding of selected) {
      // One BullMQ job per qualifying finding, deduplicated by a stable
      // jobId so a worker crash/retry or an accidental double-enqueue can
      // never spawn two concurrent remediation runs for the same finding.
      await aiRemediationQueue.add(
        'remediate',
        { findingId: finding.id, auto: true },
        { jobId: `auto-remediate-${finding.id}` }
      );
    }
  } catch (err) {
    logger.error({ err, scanId, repositoryId }, 'Failed to start automatic remediation phase');
    await finalizeScanWithNoAutoRemediation(
      scanId,
      repositoryId,
      'Automatic remediation could not be started due to an internal error — findings can still be remediated manually.'
    ).catch((finalizeErr) => {
      logger.error({ err: finalizeErr, scanId }, 'Failed to finalize scan after auto-remediation start failure');
    });
  }
}
