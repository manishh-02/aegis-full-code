import { UnrecoverableError } from 'bullmq';

import { logger } from '../utils/logger.js';
import { findScanById, updateScanStatus, upsertScanStage } from '../db/repositories/scanRepository.js';
import { findRepositoryById, updateRepositoryStats } from '../db/repositories/repositoryRepository.js';
import { createAnalysisResult } from '../db/repositories/analysisResultRepository.js';
import { createFinding } from '../db/repositories/findingRepository.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import { embeddingQueue, type AnalysisJobData } from '../queues/definitions.js';
import { analyzeRepository, type EngineFinding } from '../grpc/engineClient.js';
import type { ScanStage } from '../types/domain.js';

/**
 * Analysis stage of the Aegis pipeline.
 *
 * Responsibilities (real, not mocked):
 *  1. Look up the scan + repository, and the local on-disk snapshot path
 *     the INGESTION stage already recorded in `scan_stages.metadata`
 *     (`localSnapshotPath`) — this is the same directory the ingestion
 *     worker extracted the GitHub tarball into (see ingestionService.ts).
 *  2. Call the C++ analysis engine over gRPC (`analyzeRepository`), which
 *     walks that directory with its own AST/CFG/call-graph/dependency-graph
 *     pipeline (Phase 3) and returns structural metrics plus a list of
 *     security/complexity/architecture findings.
 *  3. Persist the structural result into `analysis_results` and each
 *     finding into `findings` (+ `finding_evidence`), advance the
 *     ANALYSIS scan_stages row, and publish live WebSocket events.
 *  4. Hand off to the next pipeline stage (`aegis-embedding`), which is
 *     consumed by a genuine, running worker (see `embeddingWorker.ts` /
 *     `embeddingService.ts`) that chunks the analyzed source, generates
 *     embeddings, and — for qualifying findings — automatically continues
 *     the pipeline into AI remediation.
 *
 * Note on fingerprints: see docs/DECISIONS.md — the engine's own
 * FNV-1a-based `fingerprint` per finding is deliberately NOT threaded into
 * `createFinding()`. The backend's `findings` table has its own,
 * independent sha256-based fingerprint (`computeFindingFingerprint`, keyed
 * on repositoryId+ruleId+filePath+startLine) which is what enforces
 * uniqueness at the DB level. The two fingerprint schemes solve different
 * problems (engine-side incremental dedupe vs. backend-side cross-scan
 * identity) and conflating them would risk silently breaking either
 * invariant if the engine's algorithm ever changes independently of the
 * backend's.
 */

export interface AnalysisResultSummary {
  fileCount: number;
  functionCount: number;
  classCount: number;
  findingsCount: number;
}

function extractLocalSnapshotPath(stages: ScanStage[]): string | null {
  const ingestion = stages.find((s) => s.name === 'INGESTION');
  const path = ingestion?.metadata?.localSnapshotPath;
  return typeof path === 'string' ? path : null;
}

async function persistFinding(
  finding: EngineFinding,
  scanId: string,
  repositoryId: string
): Promise<void> {
  await createFinding({
    scanId,
    repositoryId,
    ruleId: finding.ruleId,
    category: finding.category,
    severity: finding.severity,
    title: finding.title,
    description: finding.description,
    filePath: finding.filePath,
    startLine: finding.startLine,
    endLine: finding.endLine,
    cwe: finding.cwe,
    confidence: finding.confidence,
    evidence: finding.snippet
      ? [
          {
            filePath: finding.filePath,
            startLine: finding.startLine,
            endLine: finding.endLine,
            snippet: finding.snippet,
            note: null,
          },
        ]
      : [],
  });
}

export async function processAnalysisJob(data: AnalysisJobData): Promise<AnalysisResultSummary> {
  const { scanId, repositoryId } = data;

  const scan = await findScanById(scanId);
  if (!scan) {
    throw new UnrecoverableError(`Scan ${scanId} not found — cannot process analysis job`);
  }

  const repository = await findRepositoryById(repositoryId);
  if (!repository) {
    throw new UnrecoverableError(`Repository ${repositoryId} not found — cannot process analysis job`);
  }

  const repoPath = extractLocalSnapshotPath(scan.stages);
  if (!repoPath) {
    const message =
      `No local snapshot path recorded for scan ${scanId} (missing scan_stages.INGESTION.metadata.localSnapshotPath). ` +
      'The ingestion stage must complete successfully before analysis can run.';
    throw new UnrecoverableError(message);
  }

  await updateScanStatus(scanId, 'running', {});
  await upsertScanStage(scanId, 'ANALYSIS', { status: 'running', progress: 0, started: true });
  await publishScanEvent('ANALYSIS_STARTED', scanId, repositoryId, { repoPath });

  try {
    logger.info({ scanId, repositoryId, repoPath }, 'Calling analysis engine (gRPC AnalyzeRepository)');
    await upsertScanStage(scanId, 'ANALYSIS', { progress: 20, message: 'Running C++ analysis engine' });

    const result = await analyzeRepository({ scanId, repositoryId, repoPath });

    await upsertScanStage(scanId, 'ANALYSIS', { progress: 70, message: 'Persisting analysis results' });

    await createAnalysisResult({
      scanId,
      repositoryId,
      engineVersion: result.engineVersion,
      fileCount: result.fileCount,
      functionCount: result.functionCount,
      classCount: result.classCount,
      durationMs: result.durationMs,
      dependencyGraph: result.dependencyGraph,
      callGraph: result.callGraph,
      circularDependencies: result.circularDependencies,
    });

    for (const finding of result.findings) {
      await persistFinding(finding, scanId, repositoryId);
    }

    await updateRepositoryStats(repositoryId, {
      functionCount: result.functionCount,
      classCount: result.classCount,
      dependencyCount: result.dependencyGraph.length,
    });

    await upsertScanStage(scanId, 'ANALYSIS', {
      status: 'completed',
      progress: 100,
      message: `Analyzed ${result.fileCount} files: ${result.functionCount} functions, ${result.classCount} classes, ${result.findings.length} findings`,
      metadata: {
        engineVersion: result.engineVersion,
        durationMs: result.durationMs,
        circularDependencyCount: result.circularDependencies.length,
      },
      finished: true,
    });
    await publishScanEvent('ANALYSIS_COMPLETED', scanId, repositoryId, {
      fileCount: result.fileCount,
      functionCount: result.functionCount,
      classCount: result.classCount,
      durationMs: result.durationMs,
    });
    await publishScanEvent('FINDINGS_GENERATED', scanId, repositoryId, {
      findingsCount: result.findings.length,
    });

    // Hand off to the next pipeline stage. The `aegis-embedding` queue is
    // actively consumed by embeddingWorker.ts, which chunks the analyzed
    // source, generates embeddings, and drives the rest of the pipeline.
    await upsertScanStage(scanId, 'EMBEDDING', { status: 'pending', progress: 0 });
    await embeddingQueue.add('embed', { scanId, repositoryId });

    logger.info(
      { scanId, repositoryId, fileCount: result.fileCount, findingsCount: result.findings.length },
      'Analysis stage completed'
    );

    return {
      fileCount: result.fileCount,
      functionCount: result.functionCount,
      classCount: result.classCount,
      findingsCount: result.findings.length,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, scanId, repositoryId }, 'Analysis stage failed');
    await upsertScanStage(scanId, 'ANALYSIS', { status: 'failed', message, finished: true });
    await updateScanStatus(scanId, 'failed', { errorMessage: message, finished: true });
    await publishScanEvent('SCAN_FAILED', scanId, repositoryId, { stage: 'ANALYSIS', reason: message });

    if (err instanceof UnrecoverableError) {
      throw err;
    }
    // Transient errors (engine temporarily down, gRPC deadline exceeded,
    // etc.) are rethrown as-is so BullMQ's configured exponential-backoff
    // retry (3 attempts) gets a chance to succeed on a later attempt.
    throw err;
  }
}
