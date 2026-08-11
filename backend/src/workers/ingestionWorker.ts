import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { QUEUE_NAMES, type IngestionJobData } from '../queues/definitions.js';
import { processIngestionJob } from '../services/ingestionService.js';

/**
 * BullMQ Worker (consumer) for the `aegis-ingestion` queue — the first real
 * "Background Worker" in the Aegis pipeline (see docs/ARCHITECTURE.md's
 * pipeline diagram: ... -> Redis+BullMQ -> Background Worker -> C++ Analysis
 * Engine -> ...). This process is intentionally separate from the Express
 * API server (src/index.ts) and is started as its own PM2 app
 * (`aegis-ingestion-worker`, see root ecosystem.config.cjs) — a crash or a
 * long GitHub download in the worker must never block API request handling,
 * and vice versa.
 *
 * BullMQ requires a Redis connection created with `maxRetriesPerRequest:
 * null` for workers, same as for queue producers (see queues/definitions.ts
 * and queues/redis.ts) but this worker manages its own dedicated connection
 * rather than sharing one — Worker instances hold long-lived blocking
 * connections distinct from either the producer or pub/sub connections.
 */
export function createIngestionWorker(): Worker<IngestionJobData> {
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  const worker = new Worker<IngestionJobData>(
    QUEUE_NAMES.ingestion,
    async (job: Job<IngestionJobData>) => {
      logger.info({ jobId: job.id, data: job.data }, 'Processing ingestion job');
      return processIngestionJob(job.data);
    },
    {
      connection,
      concurrency: config.QUEUE_CONCURRENCY_INGESTION,
    }
  );

  worker.on('completed', (job, result) => {
    logger.info({ jobId: job.id, scanId: job.data.scanId, result }, 'Ingestion job completed');
  });

  worker.on('failed', (job, err) => {
    logger.error(
      { jobId: job?.id, scanId: job?.data.scanId, err, attemptsMade: job?.attemptsMade },
      'Ingestion job failed'
    );
  });

  worker.on('error', (err) => {
    logger.error({ err }, 'Ingestion worker connection error');
  });

  return worker;
}
