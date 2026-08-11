import type { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';

/**
 * Attaches a unique request ID to every incoming request (or reuses an
 * inbound X-Request-Id header, e.g. propagated from an upstream load
 * balancer), and echoes it back in the response. This ID is threaded
 * through logs, error responses, scan/job correlation for tracing the full
 * GitHub webhook -> API -> queue -> worker -> engine -> AI -> sandbox -> PR
 * pipeline (see docs/ARCHITECTURE.md "Observability").
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction) {
  const inbound = req.headers['x-request-id'];
  const id = typeof inbound === 'string' && inbound.length > 0 ? inbound : randomUUID();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
}
