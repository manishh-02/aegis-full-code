import http from 'http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import { pinoHttp } from 'pino-http';

import { config } from './config/env.js';
import { logger } from './utils/logger.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';
import { createWebSocketServer } from './ws/server.js';
import { checkDatabaseHealth } from './db/pool.js';
import { checkRedisHealth } from './queues/redis.js';

import { authRouter } from './routes/auth.js';
import { repositoriesRouter } from './routes/repositories.js';
import { scansRouter } from './routes/scans.js';
import { findingsRouter } from './routes/findings.js';
import { patchesRouter } from './routes/patches.js';
import { githubRouter } from './routes/github.js';
import { pullRequestsRouter } from './routes/pullRequests.js';
import { systemRouter } from './routes/system.js';
import { webhooksRouter } from './routes/webhooks.js';

const app = express();

app.use(helmet());
app.use(
  cors({
    origin: config.CORS_ORIGIN,
    credentials: true,
  })
);
app.use(cookieParser());
app.use(compression());
// Capture the raw request body alongside the parsed JSON body. This is
// required for the GitHub webhook receiver (routes/webhooks.ts), which must
// verify the HMAC-SHA256 signature GitHub computes over the exact raw bytes
// of the payload — verifying against a re-serialized JSON.stringify(req.body)
// would silently break on any key-order/whitespace difference and is not a
// correct signature check. `express.json`'s `verify` hook lets us stash the
// raw Buffer without adding a second body-parsing pass.
app.use(
  express.json({
    limit: '5mb',
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
    },
  })
);
app.use(requestIdMiddleware);
app.use(
  pinoHttp({
    logger,
    customProps: (req) => ({ requestId: (req as express.Request & { id?: string }).id }),
  })
);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: config.APP_NAME });
});

app.use('/api/auth', authRouter);
app.use('/api/repositories', repositoriesRouter);
app.use('/api/scans', scansRouter);
app.use('/api/findings', findingsRouter);
app.use('/api/patches', patchesRouter);
app.use('/api/github', githubRouter);
app.use('/api/pull-requests', pullRequestsRouter);
app.use('/api/system', systemRouter);
app.use('/api/webhooks', webhooksRouter);

app.use(notFoundHandler);
app.use(errorHandler);

const httpServer = http.createServer(app);
createWebSocketServer(httpServer);

async function start() {
  const [dbUp, redisUp] = await Promise.all([checkDatabaseHealth(), checkRedisHealth()]);
  if (!dbUp) {
    logger.error('Database health check failed at startup — check DATABASE_URL in .env and that PostgreSQL is running.');
  }
  if (!redisUp) {
    logger.error('Redis health check failed at startup — check REDIS_URL in .env and that Redis is running.');
  }

  httpServer.listen(config.BACKEND_PORT, config.BACKEND_HOST, () => {
    logger.info(
      { port: config.BACKEND_PORT, host: config.BACKEND_HOST, env: config.NODE_ENV },
      `Aegis backend listening on http://${config.BACKEND_HOST}:${config.BACKEND_PORT}`
    );
  });
}

start().catch((err) => {
  logger.error({ err }, 'Fatal error during backend startup');
  process.exit(1);
});

function shutdown(signal: string) {
  logger.info({ signal }, 'Shutting down gracefully...');
  httpServer.close(() => {
    process.exit(0);
  });
  // Force-exit if graceful shutdown hangs.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
