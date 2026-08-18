import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { QUEUE_NAMES, type PrCreationJobData } from '../queues/definitions.js';
import { processPrCreationJob } from '../services/prCreationService.js';

export function createPrCreationWorker(): Worker<PrCreationJobData> {
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  const worker = new Worker<PrCreationJobData>(
    QUEUE_NAMES.prCreation,
    async (job: Job<PrCreationJobData>) => {
      logger.info({ jobId: job.id, data: job.data }, 'Processing PR-creation job');
      const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      return processPrCreationJob(job.data, { isLastAttempt });
    },
    {
      connection,
      concurrency: config.QUEUE_CONCURRENCY_PR,
    }
  );

  worker.on('completed', (job, result) => {
    logger.info({ jobId: job.id, patchId: job.data.patchId, result }, 'PR-creation job completed');
  });

  worker.on('failed', (job, err) => {
    logger.error(
      { jobId: job?.id, patchId: job?.data.patchId, err, attemptsMade: job?.attemptsMade },
      'PR-creation job failed'
    );
  });

  worker.on('error', (err) => {
    logger.error({ err }, 'PR-creation worker connection error');
  });

  return worker;
}
