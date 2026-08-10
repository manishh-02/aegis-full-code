import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { QUEUE_NAMES, type AnalysisJobData } from '../queues/definitions.js';
import { processAnalysisJob } from '../services/analysisService.js';

/**
 * BullMQ Worker (consumer) for the `aegis-analysis` queue — the second real
 * Background Worker in the Aegis pipeline: ... -> aegis-ingestion ->
 * aegis-analysis -> [C++ Analysis Engine via gRPC] -> aegis-embedding -> ...
 *
 * Mirrors ingestionWorker.ts's structure exactly (dedicated Redis
 * connection with `maxRetriesPerRequest: null`, concurrency from env,
 * completed/failed/error logging). Runs inside the same `aegis-*-worker`
 * PM2 process as the ingestion worker (see worker.ts) — both are
 * lightweight Node-side consumers; the actual CPU-heavy work for this stage
 * happens in the separate C++ engine process, reached over gRPC.
 */
export function createAnalysisWorker(): Worker<AnalysisJobData> {
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  const worker = new Worker<AnalysisJobData>(
    QUEUE_NAMES.analysis,
    async (job: Job<AnalysisJobData>) => {
      logger.info({ jobId: job.id, data: job.data }, 'Processing analysis job');
      return processAnalysisJob(job.data);
    },
    {
      connection,
      concurrency: config.QUEUE_CONCURRENCY_ANALYSIS,
    }
  );

  worker.on('completed', (job, result) => {
    logger.info({ jobId: job.id, scanId: job.data.scanId, result }, 'Analysis job completed');
  });

  worker.on('failed', (job, err) => {
    logger.error(
      { jobId: job?.id, scanId: job?.data.scanId, err, attemptsMade: job?.attemptsMade },
      'Analysis job failed'
    );
  });

  worker.on('error', (err) => {
    logger.error({ err }, 'Analysis worker connection error');
  });

  return worker;
}
