# AEGIS

**Autonomous AI Software Engineering & Code Remediation Platform**

AEGIS watches a GitHub repository, statically analyzes every push with a
native C++ analysis engine, generates AI-authored patches for the issues it
finds, validates those patches in an isolated sandbox (real build + real
tests + a re-run of the analysis engine), and — only once validation
passes — opens a real pull request back on GitHub. A React frontend shows
every scan's status live over WebSockets.

This is a real, working system: every pipeline stage runs actual code
against actual PostgreSQL/Redis/gRPC/GitHub/OpenAI/S3 integrations. There
are no mocked pipeline stages and no fabricated "success" responses — a
missing credential fails a specific route with a clear
`IntegrationNotConfiguredError` (HTTP 503), never a fake green checkmark.

> Full technical detail: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) ·
> API reference: [`docs/API.md`](docs/API.md) · design decisions:
> [`docs/DECISIONS.md`](docs/DECISIONS.md) · build log:
> [`docs/PROGRESS.md`](docs/PROGRESS.md)

## Pipeline

```
GitHub push → Webhook → Backend API → PostgreSQL → Redis+BullMQ
  → Background Worker → C++ Analysis Engine (gRPC)
  → AST/CFG/Call-Graph/Dependency-Graph → Security/Complexity/Architecture Findings
  → RAG (pgvector) + GenAI Agent → Patch Generation
  → Isolated Validation Sandbox (build + tests + re-analysis)
  → GitHub Branch → Commit → Pull Request
```

with live scan status pushed to the frontend over WebSockets at every
stage. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full
diagram and component breakdown.

## Feature status

**Completed**

- GitHub OAuth login + GitHub App/webhook ingestion, HMAC-SHA256-verified
  (`crypto.timingSafeEqual`) webhook signatures
- Full REST API with JWT auth + RBAC (`admin`/`member`/`viewer`),
  ownership-scoped access to every resource (see `docs/API.md`)
- PostgreSQL schema (repositories, scans, findings, patches, validation
  runs, pull requests, code chunks with pgvector embeddings)
- Redis + BullMQ across 6 pipeline queues (`aegis-ingestion`,
  `aegis-analysis`, `aegis-embedding`, `aegis-ai-remediation`,
  `aegis-validation`, `aegis-pr-creation`), one background worker process
  consuming all of them
- Native C++17 analysis engine (gRPC/Protobuf) implementing real DSA:
  DFS/BFS repo walk, Tarjan SCC cycle detection, Aho-Corasick multi-pattern
  security scanning, an LRU cache, cyclomatic complexity scoring, and a
  heuristic call graph — 14 passing unit tests (`ctest`)
- RAG retrieval (pgvector similarity search) + GenAI patch-generation agent
  (OpenAI)
- Isolated sandbox patch validation (resource-limited, network-disabled
  process running the real build + test suite + a re-run of the engine)
- Autonomous GitHub PR creation (branch, commit, PR body) for validated
  patches
- AWS S3 best-effort repository-snapshot archival + presigned downloads
- React + TypeScript + Tailwind frontend: repository import, scan history,
  live scan status (Socket.IO), findings/patches/PR review, system status
  dashboard
- Automated tests: 60 backend (Vitest+Supertest) + 26 frontend
  (Vitest+React Testing Library) + 14 engine (ctest) — all exercising real
  implementation code
- Docker: multi-stage `Dockerfile`s for backend/frontend/engine +
  `docker-compose.yml` orchestrating the full stack
- CI: `.github/workflows/ci.yml` — lint/typecheck/test for backend +
  frontend, build+test for the engine, and an image-build check for all
  three Dockerfiles, on every push/PR

**Not yet implemented / hardening backlog** (tracked in
[`docs/PROGRESS.md`](docs/PROGRESS.md))

- Per-repository authorization on WebSocket room subscription (currently
  gated by a valid JWT, not yet by verified repo ownership at subscribe
  time)
- GitHub App installation flow as an alternative to per-user OAuth (App
  scaffolding exists in `.env.example`/`config/env.ts`; the OAuth path is
  the one exercised end-to-end so far)
- Horizontal scaling guidance for the engine in a genuinely
  multi-host deployment (see ADR-1 in `docs/DECISIONS.md` — the current
  `repo_path`-based RPC contract assumes a shared filesystem or an
  engine-side S3 fetch, which is designed for but not yet implemented)

## URLs (local)

| Service | URL |
|---|---|
| Frontend (Vite dev / PM2 preview) | http://localhost:8080 |
| Frontend (docker-compose / nginx) | http://localhost:8080 |
| Backend API | http://localhost:4000 |
| Health check | http://localhost:4000/health |
| System status | http://localhost:4000/api/system/status |
| C++ engine (gRPC, internal) | localhost:50051 |

## Data architecture

- **PostgreSQL 17 + pgvector**: relational store for every domain entity
  plus vector columns for RAG embedding similarity search. Schema:
  `backend/src/db/migrations/0001_initial_schema.up.sql`.
- **Redis 7 + BullMQ**: 6 job queues (one per pipeline stage) and the
  Pub/Sub event bus behind live WebSocket updates.
- **AWS S3**: best-effort object storage for archived repository snapshots
  (never required for the pipeline to function — see
  `IntegrationNotConfiguredError`).
- Full entity-relationship description: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#4-data-model-postgresql).

## Quick start

### Option A — Docker Compose (recommended, closest to production)

```bash
cp .env.example .env      # fill in real values for any integrations you want live; safe to leave blank otherwise
docker compose --profile tools run --rm migrate   # apply DB schema once
docker compose up --build
```

Then open http://localhost:8080.

### Option B — Sandbox / bare-metal dev

```bash
bash scripts/dev-recover.sh   # idempotent: installs Postgres/Redis/deps, builds everything, starts PM2
```

See `scripts/dev-recover.sh` for exactly what it does; it is safe to re-run
any time (e.g. after an environment reset).

### Running tests directly

```bash
cd backend && npm test     # 60 Vitest tests
cd frontend && npm test    # 26 Vitest + React Testing Library tests
cd engine/build && ctest --output-on-failure   # 14 C++ unit tests
```

## Configuration

All configuration is environment-variable driven — see
[`.env.example`](.env.example) for the full, documented list (general,
backend server, PostgreSQL, Redis, auth/JWT, GitHub App/OAuth/webhook, AWS
S3, OpenAI, engine gRPC, BullMQ concurrency, sandbox limits, rate limiting,
observability). **`.env.example` ships with every variable name but no
real values; `.env` is gitignored and must never contain real secrets in
version control.** Any route that needs a credential which is blank in
`.env` fails cleanly with HTTP 503 `IntegrationNotConfiguredError` instead
of a fabricated success — see `docs/API.md` for the exact response shape.

## User guide

1. Sign in via GitHub OAuth (or register with email/password).
2. Import a repository you own on GitHub (`Repositories` page → connects a
   real webhook if `GITHUB_WEBHOOK_SECRET` is configured, otherwise you can
   still trigger scans manually).
3. Push a commit, or click "Scan now" — watch the scan's status update
   live on the `Scans` page as it moves through ingestion → analysis →
   embedding.
4. Open a finding and click "Remediate with AI" (requires `OPENAI_API_KEY`)
   — the agent generates a patch, which is automatically sent to the
   isolated validation sandbox.
5. If validation passes, AEGIS opens a real pull request on the source
   repository containing the fix.
6. The `System` page shows live health for every dependency (database,
   redis, engine, S3, and which external integrations are currently
   configured).

## Deployment

- **Platform**: Docker Compose (self-hosted) or the sandbox/PM2 setup for
  development. This is a long-running Node/Express + PostgreSQL + Redis +
  native C++ binary stack — **not** a Cloudflare Workers/Pages project (no
  serverless edge runtime is used anywhere in this codebase).
- **Tech stack**: React + TypeScript + Tailwind (frontend) · Node.js +
  TypeScript + Express (backend) · C++17 + CMake + gRPC/Protobuf (engine) ·
  PostgreSQL 17 + pgvector · Redis 7 + BullMQ · AWS S3 · GitHub
  OAuth/App/Webhooks/REST · OpenAI (embeddings + chat completions).
- **CI**: GitHub Actions (`.github/workflows/ci.yml`).

## License

MIT — see [`LICENSE`](LICENSE).

---

Made by Manish
