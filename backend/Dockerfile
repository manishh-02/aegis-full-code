# =============================================================================
# AEGIS Backend — Node.js + TypeScript + Express API server / BullMQ worker
#
# This single Dockerfile builds one image that is reused for BOTH the
# `aegis-backend` (HTTP API) and `aegis-ingestion-worker` (BullMQ consumer)
# runtime services — see docker-compose.yml, which overrides `command` per
# service (`node dist/index.js` vs `node dist/worker.js`). This mirrors the
# two PM2 apps defined in ecosystem.config.cjs for local/sandbox development.
#
# IMPORTANT — build context is the REPO ROOT (see docker-compose.yml's
# `build.context: .` + `build.dockerfile: backend/Dockerfile`), NOT
# `./backend`. This is required because backend/src/grpc/engineClient.ts
# loads the gRPC contract straight off disk at runtime via a path relative
# to its own compiled location (resolves to /engine/proto/analysis.proto
# inside the image, mirroring the sandbox layout where engine/ is a sibling
# of backend/). Building from `./backend` alone cannot see `../engine`, so
# the proto file is copied in explicitly from the repo-root context below.
#
# Multi-stage build:
#   1. deps    — install full (dev+prod) node_modules for compiling TS
#   2. build   — run `tsc` to produce dist/
#   3. runtime — copy only production node_modules + compiled dist/ + the
#                engine/proto contract, run as a non-root user, no compiler
#                / source / dev deps present
# =============================================================================

# ---- Stage 1: dependencies -------------------------------------------------
FROM node:20-slim AS deps
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci

# ---- Stage 2: build (TypeScript -> JavaScript) -----------------------------
FROM node:20-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY backend/package.json backend/package-lock.json backend/tsconfig.json ./
COPY backend/src ./src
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

# `git` is REQUIRED at runtime, not just build-time: sandboxRunner.ts's
# applyDiffToWorkdir() shells out to `git apply --check` / `git apply`
# inside the isolated `unshare` namespace to validate AI-generated patches
# before they are ever proposed as a PR (see validationService.ts). The
# node:20-slim base image does NOT ship git, so every patch-validation run
# would fail at this step with "git: command not found" even after the
# CAP_SYS_ADMIN/unshare fix (docker-compose.yml) makes `unshare` itself
# succeed — this silently defeats the entire validation stage without ever
# throwing an obviously-diagnostic error (the raw stderr just says
# "not found", easy to mis-read as a PATH issue). Installed here (not just
# in a build stage) because it's the runtime image that actually executes
# validation.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

# Run as a dedicated, unprivileged user (never root) inside the container.
RUN groupadd --system aegis && useradd --system --gid aegis --home /app aegis

# Pre-create SANDBOX_WORKDIR (see .env / config/env.ts, default
# /tmp/aegis-sandbox) with aegis:aegis ownership BEFORE `USER aegis` below.
# This directory is also declared as the `aegis_sandbox_workdir` named
# volume mount point in docker-compose.yml (shared with the `engine`
# service). Docker preserves an image layer's pre-existing directory
# ownership/permissions when a NEW named volume is first mounted over that
# path, so baking the correct ownership in here (rather than leaving it to
# default to root:root when Docker auto-creates the volume) is what allows
# the non-root `aegis` (uid 999) process to actually read/write into the
# shared sandbox volume at runtime. Without this, ingestionService.ts /
# validationService.ts fail with EACCES the moment they try to extract a
# repo snapshot into the volume.
RUN mkdir -p /tmp/aegis-sandbox && chown -R aegis:aegis /tmp/aegis-sandbox

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY backend/package.json ./

# engineClient.ts resolves the gRPC contract as a sibling of backend/ at
# runtime (relative to dist/grpc/) — inside the image that resolves to
# /engine/proto/analysis.proto. Copy just the .proto file (not the whole
# engine/ source tree) to satisfy that.
COPY engine/proto/analysis.proto /engine/proto/analysis.proto

# CRITICAL: `useradd --home /app aegis` above declares /app as aegis's home
# directory, but every COPY instruction runs as root (COPY has no --chown
# here) BEFORE `USER aegis` below, so /app and everything under it remained
# root:root. Root cause discovered via a real live end-to-end validation
# run: validationService.ts's sandboxed `npm ci` (invoked as uid 999/aegis,
# inside an `unshare --map-root-user` namespace which does NOT grant real
# root's filesystem permissions — it only remaps the calling uid to 0 within
# that new namespace) tried to create its cache dir at $HOME/.npm
# (= /app/.npm) and failed with "npm error code EACCES ... Your cache
# folder contains root-owned files", silently turning every validation run
# into a false test failure regardless of whether the AI-generated patch
# was correct. Since /app is aegis's declared $HOME, ANY tool a validated
# repository's build/test scripts invoke that caches state under $HOME
# (npm, pip, yarn, etc.) would hit the exact same failure — chowning the
# whole home directory here (not just a single cache subfolder) is the
# actual root-cause fix, exactly mirroring the /tmp/aegis-sandbox chown
# pattern above.
RUN chown -R aegis:aegis /app

USER aegis

EXPOSE 4000

# Lightweight liveness probe hitting the real /health route (see
# backend/src/index.ts) — no fabricated health logic, just an HTTP check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.BACKEND_PORT||4000)+'/health', r => process.exit(r.statusCode===200?0:1)).on('error', () => process.exit(1))"

# Default command runs the API server. docker-compose.yml overrides this to
# `node dist/worker.js` for the aegis-ingestion-worker service.
CMD ["node", "dist/index.js"]
