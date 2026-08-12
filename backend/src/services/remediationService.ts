import { UnrecoverableError } from 'bullmq';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { findFindingById, updateFindingStatus } from '../db/repositories/findingRepository.js';
import { createAiRun, completeAiRun, failAiRun, recordAiToolCall } from '../db/repositories/aiRunRepository.js';
import { createPatch } from '../db/repositories/patchRepository.js';
import { findSimilarCodeChunks } from '../db/repositories/codeChunkRepository.js';
import { embedBatch } from './embeddingClient.js';
import { generateRemediation } from './remediationClient.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import { IntegrationNotConfiguredError } from '../utils/errors.js';
import type { AiRemediationJobData } from '../queues/definitions.js';

/**
 * AI remediation stage of the Aegis pipeline — the GenAI patch-generation
 * agent. Unlike the ingestion/analysis/embedding stages (which are keyed on
 * scanId), this stage is keyed on findingId: a developer explicitly
 * triggers remediation for one finding at a time via
 * `POST /api/findings/:id/remediate` (see routes/findings.ts), which is
 * already wired and has enqueued into `aiRemediationQueue` since before
 * this worker existed.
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
 *  6. Hand off is intentionally NOT automatic to the validation-sandbox
 *     queue yet — that worker does not exist. Once written, applying a
 *     patch to the sandbox will be a similarly explicit next step.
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
  data: AiRemediationJobData
): Promise<RemediationResultSummary> {
  const { findingId } = data;

  const finding = await findFindingById(findingId);
  if (!finding) {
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

    logger.info({ findingId, aiRunId: aiRun.id, patchId: patch.id }, 'Remediation job completed with patch');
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

    if (err instanceof IntegrationNotConfiguredError || err instanceof UnrecoverableError) {
      throw err;
    }
    // Transient errors are rethrown as-is so BullMQ's configured retry can
    // get another attempt.
    throw err;
  }
}
