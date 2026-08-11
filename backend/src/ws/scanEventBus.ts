import { redisPubClient } from '../queues/redis.js';
import type { ScanEvent, ScanEventType } from '../types/domain.js';

export const SCAN_EVENTS_CHANNEL = 'aegis:scan-events';

/**
 * Publishes a scan pipeline event to Redis Pub/Sub. The Socket.IO server
 * (src/ws/server.ts) subscribes to this channel and fans events out to
 * connected clients in the relevant `repo:<id>` / `global` rooms. Using
 * Redis Pub/Sub (rather than calling io.emit directly from
 * workers/services) means workers running in a *separate process* from the
 * HTTP/WebSocket server can still deliver realtime updates.
 */
export async function publishScanEvent(
  type: ScanEventType,
  scanId: string,
  repositoryId: string,
  payload: Record<string, unknown> = {}
): Promise<void> {
  const event: ScanEvent = {
    type,
    scanId,
    repositoryId,
    timestamp: new Date().toISOString(),
    payload,
  };
  await redisPubClient.publish(SCAN_EVENTS_CHANNEL, JSON.stringify(event));
}
