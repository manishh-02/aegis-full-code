# =============================================================================
# AEGIS Backend — Node.js + TypeScript + Express API server / BullMQ worker
#
# This single Dockerfile builds one image that is reused for BOTH the
# `aegis-backend` (HTTP API) and `aegis-ingestion-worker` (BullMQ consumer)
# runtime services — see docker-compose.yml, which overrides `command` per
# service (`node dist/index.js` vs `node dist/worker.js`). This mirrors the
# two PM2 apps defined in ecosystem.config.cjs for local/sandbox development.
#
# Multi-stage build:
#   1. deps    — install full (dev+prod) node_modules for compiling TS
#   2. build   — run `tsc` to produce dist/
#   3. runtime — copy only production node_modules + compiled dist/, run as
#                a non-root user, no compiler / source / dev deps present
# =============================================================================

# ---- Stage 1: dependencies -------------------------------------------------
FROM node:20-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ---- Stage 2: build (TypeScript -> JavaScript) -----------------------------
FROM node:20-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
RUN npm run build \
    # `tsc` only emits .js from .ts — it does not copy the raw .sql
    # migration files, so backend/src/db/migrate.ts (which resolves
    # MIGRATIONS_DIR relative to its own compiled location) would find an
    # empty dist/db/migrations/ at runtime without this copy step.
    && mkdir -p dist/db/migrations \
    && cp src/db/migrations/*.sql dist/db/migrations/ \
    # Install only production deps into a separate tree, reused by the
    # runtime stage so devDependencies (tsx, typescript, vitest, ...) never
    # ship in the final image.
    && npm ci --omit=dev

# ---- Stage 3: runtime -------------------------------------------------------
FROM node:20-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Run as a dedicated, unprivileged user (never root) inside the container.
RUN groupadd --system aegis && useradd --system --gid aegis --home /app aegis

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./

USER aegis

EXPOSE 4000

# Lightweight liveness probe hitting the real /health route (see
# backend/src/index.ts) — no fabricated health logic, just an HTTP check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.BACKEND_PORT||4000)+'/health', r => process.exit(r.statusCode===200?0:1)).on('error', () => process.exit(1))"

# Default command runs the API server. docker-compose.yml overrides this to
# `node dist/worker.js` for the aegis-ingestion-worker service.
CMD ["node", "dist/index.js"]
