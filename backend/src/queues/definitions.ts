import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config/env.js';

/**
 * BullMQ queue definitions for every asynchronous stage of the Aegis
 * pipeline. BullMQ requires a dedicated ioredis connection with
 * `maxRetriesPerRequest: null`; we create one such connection here and share
 * it across all Queue producers declared in this module (BullMQ manages
 * multiplexing internally). Workers (consumers) create their own connections
 * separately. Jobs use exponential backoff retries and are configured for
 * idempotent re-processing (workers look up existing state by scanId before
 * acting).
 */
const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

export const QUEUE_NAMES = {
  ingestion: 'aegis-ingestion',
  analysis: 'aegis-analysis',
  embedding: 'aegis-embedding',
  aiRemediation: 'aegis-ai-remediation',
  validation: 'aegis-validation',
  prCreation: 'aegis-pr-creation',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

const defaultJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

export interface IngestionJobData {
  scanId: string;
  repositoryId: string;
  branch: string;
  commitSha: string;
}

export interface AnalysisJobData {
  scanId: string;
  repositoryId: string;
}

export interface EmbeddingJobData {
  scanId: string;
  repositoryId: string;
}

export interface AiRemediationJobData {
  findingId: string;
  /**
   * True when this job was enqueued automatically by the pipeline
   * orchestrator right after EMBEDDING finished (as opposed to a developer
   * manually clicking "Generate remediation" via
   * `POST /api/findings/:id/remediate`). Automatic jobs additionally:
   *  - auto-enqueue validation on successful patch generation
   *  - report their terminal outcome back to the scan's auto-remediation
   *    chain counter (`finalizeAutoRemediationChain`) so the scan can be
   *    marked `completed` once every automatically-triggered chain finishes
   */
  auto?: boolean;
}

export interface ValidationJobData {
  patchId: string;
  /** See `AiRemediationJobData.auto` — propagated through the whole chain
   *  so validationService/prCreationService know whether to respect the
   *  per-scan auto-PR cap and report chain completion. */
  auto?: boolean;
}

export interface PrCreationJobData {
  patchId: string;
  /** See `AiRemediationJobData.auto`. */
  auto?: boolean;
}

export const ingestionQueue = new Queue<IngestionJobData>(QUEUE_NAMES.ingestion, {
  connection,
  defaultJobOptions,
});
export const analysisQueue = new Queue<AnalysisJobData>(QUEUE_NAMES.analysis, {
  connection,
  defaultJobOptions,
});
export const embeddingQueue = new Queue<EmbeddingJobData>(QUEUE_NAMES.embedding, {
  connection,
  defaultJobOptions,
});
export const aiRemediationQueue = new Queue<AiRemediationJobData>(QUEUE_NAMES.aiRemediation, {
  connection,
  defaultJobOptions,
});
export const validationQueue = new Queue<ValidationJobData>(QUEUE_NAMES.validation, {
  connection,
  defaultJobOptions,
});
export const prCreationQueue = new Queue<PrCreationJobData>(QUEUE_NAMES.prCreation, {
  connection,
  defaultJobOptions,
});

export const allQueues = [
  ingestionQueue,
  analysisQueue,
  embeddingQueue,
  aiRemediationQueue,
  validationQueue,
  prCreationQueue,
];

export async function getQueueMetrics() {
  const metrics: Record<
    string,
    { active: number; waiting: number; failed: number; completed: number }
  > = {};
  for (const q of allQueues) {
    const counts = await q.getJobCounts('active', 'waiting', 'failed', 'completed');
    metrics[q.name] = {
      active: counts.active ?? 0,
      waiting: counts.waiting ?? 0,
      failed: counts.failed ?? 0,
      completed: counts.completed ?? 0,
    };
  }
  return metrics;
}
