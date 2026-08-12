import { Router } from 'express';
import { optionalAuth } from '../middleware/auth.js';
import { checkDatabaseHealth } from '../db/pool.js';
import { checkRedisHealth } from '../queues/redis.js';
import { getQueueMetrics } from '../queues/definitions.js';
import { getIntegrationStatus } from '../config/env.js';
import { checkEngineHealth } from '../grpc/engineClient.js';
import { checkS3Connectivity } from '../services/s3Service.js';
import type { SystemStatus } from '../types/domain.js';

export const systemRouter = Router();

const startedAt = Date.now();

/**
 * GET /api/system/status
 * Aggregated health/status endpoint backing the SystemPage dashboard.
 * Never fabricates "up" for a service it hasn't actually checked; database
 * and redis are pinged live, queue metrics come straight from BullMQ, and
 * `engine` now performs a real gRPC HealthCheck RPC against the C++
 * analysis engine (see grpc/engineClient.ts) — an unreachable engine
 * resolves to `ok: false` rather than throwing, so this endpoint itself
 * never crashes just because the engine happens to be down. Intentionally
 * left as optionalAuth (not requireAuth) so an unauthenticated landing page
 * could show basic public status if desired, but the frontend always calls
 * it with a bearer token attached.
 */
systemRouter.get('/status', optionalAuth, async (_req, res, next) => {
  try {
    const [databaseUp, redisUp, queues, engineHealth, s3Status] = await Promise.all([
      checkDatabaseHealth(),
      checkRedisHealth(),
      getQueueMetrics(),
      checkEngineHealth(),
      checkS3Connectivity(),
    ]);

    const status: SystemStatus = {
      api: 'up',
      database: databaseUp ? 'up' : 'down',
      redis: redisUp ? 'up' : 'down',
      queues,
      engine: engineHealth.ok ? 'up' : 'down',
      s3: s3Status,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      integrations: getIntegrationStatus(),
    };

    res.json(status);
  } catch (err) {
    next(err);
  }
});
