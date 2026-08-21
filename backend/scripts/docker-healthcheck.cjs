#!/usr/bin/env node
/**
 * Docker HEALTHCHECK probe for the shared backend image (backend/Dockerfile).
 *
 * That single image runs as either:
 *   - the HTTP API server (`node dist/index.js`) — real `/health` route on
 *     BACKEND_PORT (default 4000), see src/index.ts
 *   - the BullMQ background worker (`node dist/worker.js`) — real `/health`
 *     route on WORKER_HEALTH_PORT (default 4001), see
 *     src/services/workerHealthServer.ts
 *
 * `HEALTHCHECK_TARGET` (set per-service in docker-compose.yml /
 * ecosystem.config.cjs) tells this script which one to probe: `api` or
 * `worker`. If unset (e.g. someone runs the image manually without setting
 * it), fall back to probing BOTH real ports and succeeding if either
 * responds — still a genuine HTTP check against a real route in every case,
 * never a hardcoded pass.
 */
const http = require('http');

const BACKEND_PORT = process.env.BACKEND_PORT || 4000;
const WORKER_HEALTH_PORT = process.env.WORKER_HEALTH_PORT || 4001;
const TARGET = (process.env.HEALTHCHECK_TARGET || '').toLowerCase();

function probe(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 4000 }, (res) => {
      resolve(res.statusCode === 200);
      res.resume();
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

async function main() {
  let ok;
  if (TARGET === 'worker') {
    ok = await probe(WORKER_HEALTH_PORT);
  } else if (TARGET === 'api') {
    ok = await probe(BACKEND_PORT);
  } else {
    const [apiOk, workerOk] = await Promise.all([probe(BACKEND_PORT), probe(WORKER_HEALTH_PORT)]);
    ok = apiOk || workerOk;
  }
  process.exit(ok ? 0 : 1);
}

main();
