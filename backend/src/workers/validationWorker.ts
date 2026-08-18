import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { QUEUE_NAMES, type ValidationJobData } from '../queues/definitions.js';
import { processValidationJob } from '../services/validationService.js';

export function createValidationWorker(): Worker<ValidationJobData> {
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  const worker = new Worker<ValidationJobData>(
    QUEUE_NAMES.validation,
    async (job: Job<ValidationJobData>) => {
      logger.info({ jobId: job.id, data: job.data }, 'Processing validation job');
      const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      return processValidationJob(job.data, { isLastAttempt });
    },
    {
      connection,
      concurrency: config.QUEUE_CONCURRENCY_VALIDATION,
      // Build+test runs can legitimately take a while; give BullMQ enough
      // lock renewal headroom so a slow-but-healthy job isn't wrongly
      // reclaimed by another worker mid-run.
      lockDuration: config.SANDBOX_TIMEOUT_MS + 30_000,
    }
  );

  worker.on('completed', (job, result) => {
    logger.info({ jobId: job.id, patchId: job.data.patchId, result }, 'Validation job completed');
  });

  worker.on('failed', (job, err) => {
    logger.error(
      { jobId: job?.id, patchId: job?.data.patchId, err, attemptsMade: job?.attemptsMade },
      'Validation job failed'
    );
  });

  worker.on('error', (err) => {
    logger.error({ err }, 'Validation worker connection error');
  });

  return worker;
}
