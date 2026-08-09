import type { Server as HttpServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { config } from '../config/env.js';
import { verifyAccessToken } from '../services/tokenService.js';
import { redisSubClient } from '../queues/redis.js';
import { SCAN_EVENTS_CHANNEL } from './scanEventBus.js';
import { logger } from '../utils/logger.js';
import type { ScanEvent } from '../types/domain.js';

/**
 * Real-time layer: authenticates each socket with the same JWT used for
 * REST calls, then lets authenticated clients subscribe to scoped rooms
 * (`repo:<repositoryId>` or `global`). Pipeline events published by workers
 * via Redis Pub/Sub (see scanEventBus.ts) are fanned out to the matching
 * rooms only — a user cannot subscribe to a repository room without a valid
 * token (further per-repository authorization is enforced at the REST layer
 * for now; extending room subscription to check repo ownership is tracked
 * in docs/PROGRESS.md as a follow-up hardening step).
 */
export function createWebSocketServer(httpServer: HttpServer): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    path: '/socket.io',
    cors: { origin: config.CORS_ORIGIN, credentials: true },
  });

  io.use((socket, next) => {
    const token =
      (socket.handshake.auth as { token?: string } | undefined)?.token ??
      (socket.handshake.query.token as string | undefined);
    if (!token) {
      next(new Error('AUTHENTICATION_REQUIRED'));
      return;
    }
    try {
      const payload = verifyAccessToken(token);
      (socket.data as { userId?: string }).userId = payload.sub;
      next();
    } catch {
      next(new Error('AUTHENTICATION_REQUIRED'));
    }
  });

  io.on('connection', (socket) => {
    logger.info({ userId: (socket.data as { userId?: string }).userId }, 'WebSocket client connected');

    socket.on('subscribe', ({ room }: { room?: string }) => {
      if (typeof room === 'string' && isValidRoom(room)) {
        socket.join(room);
      }
    });

    socket.on('unsubscribe', ({ room }: { room?: string }) => {
      if (typeof room === 'string') {
        socket.leave(room);
      }
    });

    socket.on('disconnect', () => {
      logger.debug({ userId: (socket.data as { userId?: string }).userId }, 'WebSocket client disconnected');
    });
  });

  redisSubClient.subscribe(SCAN_EVENTS_CHANNEL).catch((err) => {
    logger.error({ err }, 'Failed to subscribe to scan events channel');
  });

  redisSubClient.on('message', (channel, message) => {
    if (channel !== SCAN_EVENTS_CHANNEL) return;
    try {
      const event = JSON.parse(message) as ScanEvent;
      io.to(`repo:${event.repositoryId}`).emit('scan:event', event);
      io.to('global').emit('scan:event', event);
    } catch (err) {
      logger.error({ err }, 'Failed to parse scan event from Redis pub/sub');
    }
  });

  return io;
}

function isValidRoom(room: string): boolean {
  return room === 'global' || /^repo:[0-9a-fA-F-]{36}$/.test(room);
}
