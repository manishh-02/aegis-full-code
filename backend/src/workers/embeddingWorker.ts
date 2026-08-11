import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { QUEUE_NAMES, type EmbeddingJobData } from '../queues/definitions.js';
import { processEmbeddingJob } from '../services/embeddingService.js';

/**
 * BullMQ Worker (consumer) for the `aegis-embedding` queue — the third real
 * Background Worker in the Aegis pipeline: ... -> aegis-analysis ->
 * aegis-embedding -> [OpenAI embeddings + pgvector] -> (scan completed).
 *
 * Mirrors ingestionWorker.ts / analysisWorker.ts's structure exactly
 * (dedicated Redis connection with `maxRetriesPerRequest: null`,
 * concurrency from env, completed/failed/error logging). Runs inside the
 * same `aegis-*-worker` PM2 process as the other two workers (see
 * worker.ts).
 */
export function createEmbeddingWorker(): Worker<EmbeddingJobData> {
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  const worker = new Worker<EmbeddingJobData>(
    QUEUE_NAMES.embedding,
    async (job: Job<EmbeddingJobData>) => {
      logger.info({ jobId: job.id, data: job.data }, 'Processing embedding job');
      return processEmbeddingJob(job.data);
    },
    {
      connection,
      concurrency: config.QUEUE_CONCURRENCY_EMBEDDING,
    }
  );

  worker.on('completed', (job, result) => {
    logger.info({ jobId: job.id, scanId: job.data.scanId, result }, 'Embedding job completed');
  });

  worker.on('failed', (job, err) => {
    logger.error(
      { jobId: job?.id, scanId: job?.data.scanId, err, attemptsMade: job?.attemptsMade },
      'Embedding job failed'
    );
  });

  worker.on('error', (err) => {
    logger.error({ err }, 'Embedding worker connection error');
  });

  return worker;
}
