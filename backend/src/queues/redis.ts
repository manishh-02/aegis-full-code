import { Redis } from 'ioredis';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';

/**
 * Shared ioredis connection factory. BullMQ requires `maxRetriesPerRequest: null`
 * on connections it owns; we create separate connections per concern
 * (general cache, BullMQ, pub/sub) since ioredis connections should not be
 * shared between blocking pub/sub subscribers and regular commands.
 */
function createConnection(name: string): Redis {
  const client = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });
  client.on('error', (err: Error) => logger.error({ err, connection: name }, 'Redis connection error'));
  client.on('connect', () => logger.info({ connection: name }, 'Redis connected'));
  return client;
}

export const redisClient = createConnection('cache');
export const redisPubClient = createConnection('pub');
export const redisSubClient = createConnection('sub');

export async function checkRedisHealth(): Promise<boolean> {
  try {
    const pong = await redisClient.ping();
    return pong === 'PONG';
  } catch (err) {
    logger.error({ err }, 'Redis health check failed');
    return false;
  }
}
