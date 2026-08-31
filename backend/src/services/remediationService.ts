import fsp from 'fs/promises';
import path from 'path';
import { UnrecoverableError } from 'bullmq';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { findFindingById, updateFindingStatus } from '../db/repositories/findingRepository.js';
import { findScanById } from '../db/repositories/scanRepository.js';
import { createAiRun, completeAiRun, failAiRun, recordAiToolCall } from '../db/repositories/aiRunRepository.js';
import { createPatch } from '../db/repositories/patchRepository.js';
import { findSimilarCodeChunks } from '../db/repositories/codeChunkRepository.js';
import { embedBatch } from './embeddingClient.js';
import { generateRemediation } from './remediationClient.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import { IntegrationNotConfiguredError } from '../utils/errors.js';
import { validationQueue, type AiRemediationJobData } from '../queues/definitions.js';
import { finalizeAutoRemediationChain } from './pipelineOrchestrator.js';
import type { ScanStage } from '../types/domain.js';

/**
 * AI remediation stage of the Aegis pipeline — the GenAI patch-generation
 * agent. This stage is keyed on findingId and can be triggered two ways,
 * both of which land here with the exact same processing logic:
 *  - Manually, one finding at a time, via `POST /api/findings/:id/remediate`
 *    (see routes/findings.ts) — a developer reviews findings and chooses
 *    which one to send to the GenAI agent. `data.auto` is falsy here.
 *  - Automatically, for a capped/filtered subset of a scan's findings, via
 *    `embeddingService.ts`'s `maybeStartAutoRemediation` right after the
 *    EMBEDDING stage completes (see `pipelineOrchestrator.ts` for the
 *    selection strategy: severity + confidence thresholds, per-scan cap).
 *    `data.auto` is `true` here, which additionally makes this job
 *    auto-enqueue validation on success (see step 6) and report its
 *    terminal outcome back to the scan's auto-remediation chain counter
 *    so the scan can be marked `completed` once every automatically
 *    -triggered finding has been fully processed.
 *
 * Real (not mocked) steps:
 *  1. Look up the finding + its evidence snippet.
 *  2. RAG retrieval: embed a short query built from the finding's
 *     title+description via the real OpenAI embeddings API, then run a
 *     real pgvector cosine-distance kNN search (`findSimilarCodeChunks`,
 *     Phase 4 embedding-worker milestone) to pull semantically related code
 *     from the same repository as extra context for the agent.
 *  3. Call the real OpenAI chat-completion API (`generateRemediation`) with
 *     the finding + retrieved context, requesting a structured
 *     {reasoning, diff, summary} JSON response.
 *  4. Persist the full investigation trace: one `ai_runs` row
 *     (running -> completed|failed) plus `ai_tool_calls` rows for each
 *     discrete step (rag_retrieval, patch_generation) with real
 *     input/output/duration — auditable, not a black box.
 *  5. Persist the generated diff as a `patches` row (status 'pending'),
 *     advance the finding's status, and publish AI_STARTED / AI_TOOL_CALL /
 *     PATCH_GENERATED WebSocket events.
 *  6. Hand-off: `validationWorker.ts`/`validationService.ts` fully exist and
 *     run real isolated build/test validation — every successfully
 *     generated patch (manual OR automatic trigger) is automatically
 *     enqueued onto `aegis-validation` here, deduplicated by a stable
 *     `jobId` keyed on the patch. Validation itself is always automatic;
 *     only whether the ORIGINAL remediation was manually or automatically
 *     triggered differs, and that only affects whether a scan-level
 *     "auto-remediation chain" completion is reported at the end.
 *
 * If OPENAI_API_KEY is unset, both the embedding call (RAG retrieval) and
 * the chat-completion call throw IntegrationNotConfiguredError — this
 * propagates up, marks the finding 'failed', and the ai_runs row records
 * the real error message. No fabricated patch is ever produced.
 */

export interface RemediationResultSummary {
  aiRunId: string;
  patchId: string | null;
  patchGenerated: boolean;
}

function extractLocalSnapshotPath(stages: ScanStage[]): string | null {
  const ingestion = stages.find((s) => s.name === 'INGESTION');
  const p = ingestion?.metadata?.localSnapshotPath;
  return typeof p === 'string' ? p : null;
}

/** How many lines of verbatim context to include above/below the finding's
 *  own start/end lines when building the ground-truth file excerpt passed
 *  to the remediation model. Generous enough to cover typical function
 *  bodies (the dominant finding shape — complexity/architecture findings
 *  span a whole function) while staying well within prompt-size budgets. */
const FILE_CONTEXT_PADDING_LINES = 30;

/**
 * Reads the ACTUAL current content of `filePath` from the scan's on-disk
 * snapshot and returns a verbatim, line-numbered excerpt centered on
 * [startLine, endLine] (padded by FILE_CONTEXT_PADDING_LINES on each side,
 * clamped to the file's real bounds). This is the ground-truth context
 * that fixes Bug#8 (AI-hallucinated diff-hunk context lines) — see the
 * doc comment on `RemediationContext.fileContext` in remediationClient.ts
 * for the full root-cause explanation.
 *
 * Returns null (never throws) if the snapshot path is missing, the file
 * doesn't exist, or any other read error occurs — remediation must
 * degrade gracefully to the old snippet-only behavior rather than fail
 * the whole job over what is fundamentally a best-effort context
 * enrichment step, exactly mirroring the RAG-retrieval best-effort
 * pattern already used by `retrieveRagContext` below.
 */
async function readVerbatimFileContext(
  snapshotPath: string | null,
  filePath: string,
  startLine: number,
  endLine: number
): Promise<string | null> {
  if (!snapshotPath) return null;
  try {
    // filePath is analyzer-reported and always relative to the repo root;
    // path.join + a containment check guards against a pathological
    // absolute/traversal value ever escaping the snapshot directory.
    const resolvedSnapshot = path.resolve(snapshotPath);
    const absoluteFilePath = path.resolve(resolvedSnapshot, filePath);
    if (!absoluteFilePath.startsWith(resolvedSnapshot + path.sep) && absoluteFilePath !== resolvedSnapshot) {
      logger.warn({ snapshotPath, filePath }, 'Finding filePath resolved outside snapshot dir — skipping file context read');
      return null;
    }
    const content = await fsp.readFile(absoluteFilePath, 'utf-8');
    const lines = content.split('\n');
    const from = Math.max(1, startLine - FILE_CONTEXT_PADDING_LINES);
    const to = Math.min(lines.length, endLine + FILE_CONTEXT_PADDING_LINES);
    const excerpt: string[] = [];
    for (let ln = from; ln <= to; ln++) {
      excerpt.push(`${ln}: ${lines[ln - 1] ?? ''}`);
    }
    return excerpt.join('\n');
  } catch (err) {
    logger.warn(
      { err, snapshotPath, filePath },
      'Could not read actual file content for remediation context; falling back to snippet-only'
    );
    return null;
  }
}

async function retrieveRagContext(
  aiRunId: string,
  repositoryId: string,
  queryText: string
): Promise<Array<{ filePath: string; symbolName: string | null; content: string }>> {
  const startedAt = Date.now();
  try {
    const [queryEmbedding] = await embedBatch([queryText]);
    const similar = await findSimilarCodeChunks(repositoryId, queryEmbedding, 6);
    await recordAiToolCall({
      aiRunId,
      toolName: 'rag_retrieval',
      input: { repositoryId, queryText: queryText.slice(0, 500) },
      output: { resultCount: similar.length, filePaths: similar.map((s) => s.filePath) },
      durationMs: Date.now() - startedAt,
    });
    return similar.map((s) => ({ filePath: s.filePath, symbolName: s.symbolName, content: s.content }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordAiToolCall({
      aiRunId,
      toolName: 'rag_retrieval',
      input: { repositoryId, queryText: queryText.slice(0, 500) },
      error: message,
      durationMs: Date.now() - startedAt,
    });
    // RAG retrieval is best-effort context enrichment, not a hard
    // dependency of patch generation — if it fails (e.g. no embeddings
    // exist yet for this repository, or OpenAI is unconfigured), proceed
    // with empty context rather than aborting the whole remediation run.
    // The chat-completion call below will independently surface
    // IntegrationNotConfiguredError if OpenAI itself is the problem.
    logger.warn({ err, repositoryId }, 'RAG context retrieval failed; proceeding without related chunks');
    return [];
  }
}

export async function processRemediationJob(
  data: AiRemediationJobData,
  ctx: { isLastAttempt: boolean } = { isLastAttempt: true }
): Promise<RemediationResultSummary> {
  const { findingId, auto } = data;

  const finding = await findFindingById(findingId);
  if (!finding) {
    // Note: if this was an automatically-triggered job (auto: true), the
    // finding's scan-level auto-remediation chain can never be reported as
    // complete because there is no finding row left to read the scanId
    // from. This is an extremely narrow edge case (the finding row itself
    // was deleted between selection and job processing, e.g. a cascading
    // repository deletion mid-scan) — logged loudly rather than silently
    // producing a scan stuck at 'running' forever.
    logger.error(
      { findingId, auto },
      'Finding not found for remediation job — its scan auto-remediation chain (if any) cannot be finalized'
    );
    throw new UnrecoverableError(`Finding ${findingId} not found — cannot process remediation job`);
  }

  const aiRun = await createAiRun({ findingId, model: config.OPENAI_CHAT_MODEL });
  await publishScanEvent('AI_STARTED', finding.scanId, finding.repositoryId, {
    findingId,
    aiRunId: aiRun.id,
  });

  try {
    const querySnippet = finding.evidence[0]?.snippet ?? '';
    const ragQuery = `${finding.title}\n${finding.description}\n${querySnippet}`.slice(0, 2000);

    const relatedChunks = await retrieveRagContext(aiRun.id, finding.repositoryId, ragQuery);
    await publishScanEvent('AI_TOOL_CALL', finding.scanId, finding.repositoryId, {
      findingId,
      aiRunId: aiRun.id,
      tool: 'rag_retrieval',
      relatedChunkCount: relatedChunks.length,
    });

    // Bug#8 deep fix: read the ACTUAL current file content from the scan's
    // on-disk snapshot (same field analysisService.ts/embeddingService.ts/
    // validationService.ts already read) so the model has verbatim ground
    // truth for the exact surrounding lines, instead of only the
    // analyzer's single-line snippet + semantically-similar RAG chunks.
    // Best-effort: never blocks or fails remediation if the snapshot is
    // unavailable or the file can't be read.
    const scanForContext = await findScanById(finding.scanId);
    const snapshotPath = scanForContext ? extractLocalSnapshotPath(scanForContext.stages) : null;
    const fileContext = await readVerbatimFileContext(
      snapshotPath,
      finding.filePath,
      finding.startLine,
      finding.endLine
    );
    await recordAiToolCall({
      aiRunId: aiRun.id,
      toolName: 'file_context_read',
      input: { filePath: finding.filePath, startLine: finding.startLine, endLine: finding.endLine },
      output: { found: fileContext !== null, contextLength: fileContext?.length ?? 0 },
      durationMs: 0,
    });

    const genStartedAt = Date.now();
    let result;
    try {
      result = await generateRemediation({
        findingTitle: finding.title,
        findingDescription: finding.description,
        ruleId: finding.ruleId,
        category: finding.category,
        severity: finding.severity,
        cwe: finding.cwe,
        filePath: finding.filePath,
        startLine: finding.startLine,
        endLine: finding.endLine,
        snippet: querySnippet || null,
        relatedChunks,
        fileContext,
      });
      await recordAiToolCall({
        aiRunId: aiRun.id,
        toolName: 'patch_generation',
        input: { findingId, model: config.OPENAI_CHAT_MODEL },
        output: { summary: result.summary, diffLength: result.diff.length },
        durationMs: Date.now() - genStartedAt,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await recordAiToolCall({
        aiRunId: aiRun.id,
        toolName: 'patch_generation',
        input: { findingId, model: config.OPENAI_CHAT_MODEL },
        error: message,
        durationMs: Date.now() - genStartedAt,
      });
      throw err;
    }

    if (!result.diff || result.diff.trim().length === 0) {
      // The model explicitly declined to produce a confident fix — this is
      // a valid, honest outcome, not an error. Record it as such.
      await completeAiRun(aiRun.id, result.reasoning || 'Model did not produce a confident patch.');
      await updateFindingStatus(findingId, 'ai_investigating');
      logger.info({ findingId, aiRunId: aiRun.id }, 'Remediation run completed with no patch produced');
      if (auto) {
        await finalizeAutoRemediationChain(finding.scanId);
      }
      return { aiRunId: aiRun.id, patchId: null, patchGenerated: false };
    }

    const patch = await createPatch({
      findingId,
      aiRunId: aiRun.id,
      diff: result.diff,
      summary: result.summary,
    });
    await completeAiRun(aiRun.id, result.reasoning);
    await updateFindingStatus(findingId, 'patch_generated');
    await publishScanEvent('PATCH_GENERATED', finding.scanId, finding.repositoryId, {
      findingId,
      aiRunId: aiRun.id,
      patchId: patch.id,
      summary: patch.summary,
    });

    // Every successfully generated patch — manual or automatic trigger —
    // is automatically validated in the isolated sandbox. Deduplicated by
    // a stable jobId keyed on the patch so a retried/duplicate remediation
    // job can never enqueue two concurrent validation runs for the same
    // patch.
    await validationQueue.add('validate', { patchId: patch.id, auto }, { jobId: `validate-${patch.id}` });
    await updateFindingStatus(findingId, 'validating');
    await publishScanEvent('VALIDATION_STARTED', finding.scanId, finding.repositoryId, {
      findingId,
      patchId: patch.id,
      auto: Boolean(auto),
    });

    logger.info(
      { findingId, aiRunId: aiRun.id, patchId: patch.id },
      'Remediation job completed with patch; enqueued for validation'
    );
    return { aiRunId: aiRun.id, patchId: patch.id, patchGenerated: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, findingId, aiRunId: aiRun.id }, 'Remediation job failed');
    await failAiRun(aiRun.id, message);
    await updateFindingStatus(findingId, 'failed');
    await publishScanEvent('SCAN_FAILED', finding.scanId, finding.repositoryId, {
      findingId,
      aiRunId: aiRun.id,
      stage: 'AI_REMEDIATION',
      reason: message,
    });

    const isPermanent = err instanceof IntegrationNotConfiguredError || err instanceof UnrecoverableError;
    // Only report this chain terminal once we know BullMQ will not retry:
    // either the error is permanent (no retry could ever help), or this was
    // already the last configured attempt. A transient failure that will
    // still be retried must NOT increment the completed-chain counter, or
    // the scan could be marked 'completed' while a retry is still pending.
    if (auto && (isPermanent || ctx.isLastAttempt)) {
      await finalizeAutoRemediationChain(finding.scanId);
    }

    if (isPermanent) {
      throw err;
    }
    // Transient errors are rethrown as-is so BullMQ's configured retry can
    // get another attempt.
    throw err;
  }
}
