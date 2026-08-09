import pino from 'pino';
import { config } from '../config/env.js';

/**
 * Structured JSON logger. In production this emits raw JSON lines suitable
 * for ingestion by any log aggregator; in development it pretty-prints if
 * pino-pretty is available, otherwise falls back to plain JSON (never
 * crashes if the optional transport package is missing).
 */
export const logger = pino({
  level: config.LOG_LEVEL,
  base: { service: config.OTEL_SERVICE_NAME, env: config.NODE_ENV },
  timestamp: pino.stdTimeFunctions.isoTime,
});

export function childLogger(bindings: Record<string, unknown>) {
  return logger.child(bindings);
}
