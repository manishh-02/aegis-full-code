import { logger } from './utils/logger.js';
import { config } from './config/env.js';
import { checkDatabaseHealth } from './db/pool.js';
import { checkRedisHealth } from './queues/redis.js';
import { createIngestionWorker } from './workers/ingestionWorker.js';
import { createAnalysisWorker } from './workers/analysisWorker.js';
import { createEmbeddingWorker } from './workers/embeddingWorker.js';
import { createAiRemediationWorker } from './workers/aiRemediationWorker.js';
import { createValidationWorker } from './workers/validationWorker.js';
import { createPrCreationWorker } from './workers/prCreationWorker.js';
import { closeEngineClient } from './grpc/engineClient.js';
import { startSandboxCleanupLoop } from './services/sandboxCleanupService.js';
import { startWorkerHealthServer } from './services/workerHealthServer.js';

/**
 * Standalone Background Worker process entrypoint.
 *
 * This is deliberately a SEPARATE Node process from the Express API server
 * (src/index.ts) — matching the required architecture:
 *   GitHub -> Webhook -> Backend API -> Redis+BullMQ -> Background Worker -> ...
 * The API server enqueues jobs; this process is the only thing that
 * dequeues and executes them. Run via PM2 as its own app
 * (`aegis-ingestion-worker`, see root ecosystem.config.cjs), independent of
 * the `aegis-backend` API process — either can be restarted, scaled, or
 * crash without taking the other down.
 *
 * As more pipeline stages get real workers (analysis, embedding,
 * ai-remediation, validation, pr-creation), they will be added here as
 * additional `create*Worker()` calls, all sharing this one process's
 * lifecycle for now. Splitting them into further-separate processes later
 * (e.g. once resource isolation between stages matters) is a pure
 * infrastructure change and does not require touching any of the worker
 * implementations themselves.
 */

async function main() {
  const [dbUp, redisUp] = await Promise.all([checkDatabaseHealth(), checkRedisHealth()]);
  if (!dbUp) {
    logger.error('Database health check failed at worker startup — check DATABASE_URL in .env.');
  }
  if (!redisUp) {
    logger.error('Redis health check failed at worker startup — check REDIS_URL in .env.');
  }

  const ingestionWorker = createIngestionWorker();
  const analysisWorker = createAnalysisWorker();
  const embeddingWorker = createEmbeddingWorker();
  const aiRemediationWorker = createAiRemediationWorker();
  const validationWorker = createValidationWorker();
  const prCreationWorker = createPrCreationWorker();

  // Periodic sweep that deletes on-disk repo snapshots
  // (SANDBOX_WORKDIR/scans/<scanId>/) for scans that finished long enough
  // ago that nothing downstream could still need them — prevents the
  // sandbox disk from filling up over the life of a long-running instance.
  // See sandboxCleanupService.ts for the exact retention/safety rules.
  const sandboxCleanup = startSandboxCleanupLoop();

  // Real (non-fabricated) HTTP health endpoint for container/orchestrator
  // health probes — see services/workerHealthServer.ts for why this is
  // needed (the worker process never binds BACKEND_PORT, so a probe against
  // that port/route would always fail even when the worker is healthy).
  const healthServer = startWorkerHealthServer();

  logger.info(
    {
      concurrency: {
        ingestion: config.QUEUE_CONCURRENCY_INGESTION,
        analysis: config.QUEUE_CONCURRENCY_ANALYSIS,
        embedding: config.QUEUE_CONCURRENCY_EMBEDDING,
        ai: config.QUEUE_CONCURRENCY_AI,
        validation: config.QUEUE_CONCURRENCY_VALIDATION,
        pr: config.QUEUE_CONCURRENCY_PR,
      },
    },
    'Aegis background worker process started (consuming: aegis-ingestion, aegis-analysis, aegis-embedding, aegis-ai-remediation, aegis-validation, aegis-pr-creation)'
  );

  const workers = [
    ingestionWorker,
    analysisWorker,
    embeddingWorker,
    aiRemediationWorker,
    validationWorker,
    prCreationWorker,
  ];

  async function shutdown(signal: string) {
    logger.info({ signal }, 'Worker process shutting down gracefully...');
    sandboxCleanup.stop();
    await Promise.all(workers.map((w) => w.close()));
    await healthServer.close();
    closeEngineClient();
    process.exit(0);
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error({ err }, 'Fatal error during worker startup');
  process.exit(1);
});
