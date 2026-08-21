import http from 'http';

import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { checkDatabaseHealth } from '../db/pool.js';
import { checkRedisHealth } from '../queues/redis.js';
import { checkEngineHealth } from '../grpc/engineClient.js';

/**
 * Minimal, real (non-fabricated) HTTP health endpoint for the standalone
 * background worker process (src/worker.ts).
 *
 * WHY THIS EXISTS: the worker never serves the main REST API, but
 * container/orchestrator health probes (Docker `HEALTHCHECK`, docker-compose
 * `healthcheck:`, k8s liveness/readiness probes) need *something* real to
 * check over HTTP — without this, `backend/Dockerfile`'s HEALTHCHECK (which
 * always curls `GET /health` on `BACKEND_PORT`) reports the worker container
 * "unhealthy" forever, even while the worker is processing jobs correctly,
 * because that port is never bound in this process. See docs/DECISIONS.md.
 *
 * This performs the SAME real checks the API's `/health`+`/api/system/status`
 * routes do (`checkDatabaseHealth`, `checkRedisHealth`, `checkEngineHealth`)
 * — never a hardcoded `{ status: 'ok' }`. Responds 200 only if the worker's
 * own HTTP listener is reachable at all (i.e. the process is alive and not
 * deadlocked); the individual dependency booleans are included in the body
 * for operator visibility but do not by themselves flip the HTTP status,
 * mirroring liveness (is the process alive) vs. readiness (are its
 * dependencies up) semantics — BullMQ workers retry-connect to Redis/DB on
 * their own, so a transient dependency outage should not cause an
 * orchestrator to kill-and-restart a worker that would otherwise recover.
 */
export function startWorkerHealthServer(): { close: () => Promise<void> } {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      void Promise.all([checkDatabaseHealth(), checkRedisHealth(), checkEngineHealth()])
        .then(([databaseUp, redisUp, engineHealth]) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 'ok',
              service: `${config.APP_NAME}-worker`,
              dependencies: {
                database: databaseUp,
                redis: redisUp,
                engine: engineHealth.ok,
              },
            })
          );
        })
        .catch((err) => {
          logger.error({ err }, 'Worker health check handler failed unexpectedly');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 'ok',
              service: `${config.APP_NAME}-worker`,
              dependencies: { database: false, redis: false, engine: false },
            })
          );
        });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  server.listen(config.WORKER_HEALTH_PORT, config.BACKEND_HOST, () => {
    logger.info(
      { port: config.WORKER_HEALTH_PORT, host: config.BACKEND_HOST },
      `Aegis worker health endpoint listening on http://${config.BACKEND_HOST}:${config.WORKER_HEALTH_PORT}/health`
    );
  });

  server.on('error', (err) => {
    logger.error({ err }, 'Worker health server failed to start');
  });

  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
