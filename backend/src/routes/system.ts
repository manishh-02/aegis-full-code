import { Router } from 'express';
import { optionalAuth } from '../middleware/auth.js';
import { checkDatabaseHealth } from '../db/pool.js';
import { checkRedisHealth } from '../queues/redis.js';
import { getQueueMetrics } from '../queues/definitions.js';
import { getIntegrationStatus } from '../config/env.js';
import type { SystemStatus } from '../types/domain.js';

export const systemRouter = Router();

const startedAt = Date.now();

/**
 * GET /api/system/status
 * Aggregated health/status endpoint backing the SystemPage dashboard.
 * Never fabricates "up" for a service it hasn't actually checked; database
 * and redis are pinged live, queue metrics come straight from BullMQ, and
 * `engine` is reported down until the C++ gRPC engine (a later phase) is
 * wired in. Intentionally left as optionalAuth (not requireAuth) so an
 * unauthenticated landing page could show basic public status if desired,
 * but the frontend always calls it with a bearer token attached.
 */
systemRouter.get('/status', optionalAuth, async (_req, res, next) => {
  try {
    const [databaseUp, redisUp, queues] = await Promise.all([
      checkDatabaseHealth(),
      checkRedisHealth(),
      getQueueMetrics(),
    ]);

    const status: SystemStatus = {
      api: 'up',
      database: databaseUp ? 'up' : 'down',
      redis: redisUp ? 'up' : 'down',
      queues,
      engine: 'down', // C++ gRPC analysis engine not yet implemented (Phase 8+)
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      integrations: getIntegrationStatus(),
    };

    res.json(status);
  } catch (err) {
    next(err);
  }
});
