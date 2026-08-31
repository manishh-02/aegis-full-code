import http from 'http';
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
import type { Worker } from 'bullmq';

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

  const workers: Worker[] = [
    ingestionWorker,
    analysisWorker,
    embeddingWorker,
    aiRemediationWorker,
    validationWorker,
    prCreationWorker,
  ];

  // ---------------------------------------------------------------------
  // Health-check HTTP server.
  //
  // Root cause fixed here: backend/Dockerfile's HEALTHCHECK (shared by both
  // the `backend` and `worker` Docker Compose services, since they reuse the
  // same image — see docker-compose.yml) probes `GET /health` over HTTP.
  // The `backend` service (src/index.ts) already serves that route via
  // Express, but this worker process previously never opened an HTTP port
  // at all — so Docker's healthcheck could NEVER succeed for the `worker`
  // container, regardless of whether the BullMQ workers themselves were
  // actually healthy. That made the container permanently "unhealthy" even
  // under totally normal operation.
  //
  // Fix: expose the same `/health` contract here, backed by REAL checks —
  // no fabricated "always ok" response. A request only gets HTTP 200 when:
  //   - the PostgreSQL connection pool responds to a live query, AND
  //   - the Redis connection responds to PING, AND
  //   - every one of the 6 BullMQ Worker instances is actually running
  //     (`worker.isRunning()` — false after a call to `.close()` or if
  //     initialization ever failed) and not paused.
  // Any other case returns HTTP 503 with a JSON breakdown of what's down,
  // so `docker compose ps` / `docker inspect` reflect the worker's true
  // state instead of silently reporting healthy nonsense.
  // ---------------------------------------------------------------------
  const healthServer = http.createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/health') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    void (async () => {
      const [dbOk, redisOk] = await Promise.all([checkDatabaseHealth(), checkRedisHealth()]);
      const workerStatus = {
        ingestion: ingestionWorker.isRunning() && !ingestionWorker.isPaused(),
        analysis: analysisWorker.isRunning() && !analysisWorker.isPaused(),
        embedding: embeddingWorker.isRunning() && !embeddingWorker.isPaused(),
        aiRemediation: aiRemediationWorker.isRunning() && !aiRemediationWorker.isPaused(),
        validation: validationWorker.isRunning() && !validationWorker.isPaused(),
        prCreation: prCreationWorker.isRunning() && !prCreationWorker.isPaused(),
      };
      const allWorkersUp = Object.values(workerStatus).every(Boolean);
      const healthy = dbOk && redisOk && allWorkersUp;

      res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: healthy ? 'ok' : 'degraded',
          service: `${config.APP_NAME}-worker`,
          database: dbOk ? 'up' : 'down',
          redis: redisOk ? 'up' : 'down',
          workers: workerStatus,
        })
      );
    })();
  });

  const WORKER_HEALTH_PORT = config.BACKEND_PORT;
  healthServer.listen(WORKER_HEALTH_PORT, config.BACKEND_HOST, () => {
    logger.info(
      { port: WORKER_HEALTH_PORT, host: config.BACKEND_HOST },
      `Aegis worker health endpoint listening on http://${config.BACKEND_HOST}:${WORKER_HEALTH_PORT}/health`
    );
  });

  async function shutdown(signal: string) {
    logger.info({ signal }, 'Worker process shutting down gracefully...');
    sandboxCleanup.stop();
    await Promise.all(workers.map((w) => w.close()));
    closeEngineClient();
    healthServer.close(() => process.exit(0));
    // Force-exit if graceful shutdown hangs.
    setTimeout(() => process.exit(0), 10_000).unref();
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error({ err }, 'Fatal error during worker startup');
  process.exit(1);
});
