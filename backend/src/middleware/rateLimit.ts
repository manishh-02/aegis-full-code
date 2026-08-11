import type { Request, Response, NextFunction } from 'express';
import { redisClient } from '../queues/redis.js';
import { config } from '../config/env.js';
import { RateLimitError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

/**
 * Fixed-window rate limiter backed by Redis (INCR + EXPIRE), keyed by
 * client IP and route prefix. Falls open (allows the request but logs a
 * warning) if Redis is unreachable, so a Redis outage degrades rather than
 * takes the whole API down.
 */
export function rateLimit(keyPrefix: string, opts?: { windowMs?: number; max?: number }) {
  const windowMs = opts?.windowMs ?? config.RATE_LIMIT_WINDOW_MS;
  const max = opts?.max ?? config.RATE_LIMIT_MAX_REQUESTS;

  return async (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const windowBucket = Math.floor(Date.now() / windowMs);
    const key = `ratelimit:${keyPrefix}:${ip}:${windowBucket}`;

    try {
      const count = await redisClient.incr(key);
      if (count === 1) {
        await redisClient.pexpire(key, windowMs);
      }
      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - count)));
      if (count > max) {
        throw new RateLimitError(`Rate limit exceeded: max ${max} requests per ${windowMs / 1000}s`);
      }
      next();
    } catch (err) {
      if (err instanceof RateLimitError) {
        next(err);
        return;
      }
      logger.warn({ err }, 'Rate limiter Redis check failed — allowing request');
      next();
    }
  };
}
