import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { QUEUE_NAMES, type AiRemediationJobData } from '../queues/definitions.js';
import { processRemediationJob } from '../services/remediationService.js';

/**
 * Structural mirror of createAnalysisWorker()/createEmbeddingWorker() —
 * dedicated ioredis connection (maxRetriesPerRequest: null, required by
 * BullMQ), concurrency from QUEUE_CONCURRENCY_AI, and completed/failed/error
 * logging.
 */
export function createAiRemediationWorker(): Worker<AiRemediationJobData> {
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  const worker = new Worker<AiRemediationJobData>(
    QUEUE_NAMES.aiRemediation,
    async (job: Job<AiRemediationJobData>) => {
      logger.info({ jobId: job.id, data: job.data }, 'Processing AI remediation job');
      const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      return processRemediationJob(job.data, { isLastAttempt });
    },
    {
      connection,
      concurrency: config.QUEUE_CONCURRENCY_AI,
    }
  );

  worker.on('completed', (job, result) => {
    logger.info({ jobId: job.id, findingId: job.data.findingId, result }, 'AI remediation job completed');
  });

  worker.on('failed', (job, err) => {
    logger.error(
      { jobId: job?.id, findingId: job?.data.findingId, err, attemptsMade: job?.attemptsMade },
      'AI remediation job failed'
    );
  });

  worker.on('error', (err) => {
    logger.error({ err }, 'AI remediation worker connection error');
  });

  return worker;
}
