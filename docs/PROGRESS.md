# AEGIS — Build Progress Log

This file is the resumable state of the Aegis build: what is implemented, what is
verified working, and what remains open. Update it after every meaningful change.

---

## Operating Rules

1. Never fabricate credentials, never fake a successful external API call, never mock a
   pipeline stage and claim it works. A missing/misconfigured integration must fail loudly
   with a clear `IntegrationNotConfiguredError` (HTTP 503), never a fabricated success.
2. Commit to git after meaningful chunks of work, with descriptive messages.
3. If the dev environment needs to be rebuilt from scratch, run `bash scripts/dev-recover.sh`.
4. Only one identity, "Manish" (`mishra.manish3632@gmail.com`), appears anywhere in this
   project's commit history, documentation, or UI (`Footer.tsx` reads "Made by Manish").

## Phase 0 — Project Initialization

Monorepo layout established: `backend/` (Express + TypeScript API + worker), `frontend/`
(React + TypeScript + Tailwind SPA), `engine/` (C++17 gRPC analysis engine). Root `.env` /
`.env.example`, `docker-compose.yml`, `README.md`, `LICENSE` (MIT), `docs/` scaffolding.

## Phase 1 — Frontend Foundation

React + TypeScript + Vite + TailwindCSS SPA. React Router pages: Login, Overview,
Repositories, Repository Detail, Scans, Scan Detail, Findings, Finding Detail, Settings,
System. Zustand for auth state, TanStack Query for server state, Socket.IO client for live
scan events. Layout shell (Sidebar/Topbar/Footer), protected routes, GitHub OAuth login
flow, Vitest + React Testing Library test setup.

## Phase 2 — Backend Foundation & REST API

Express + TypeScript API. Zod-validated environment config (`config/env.ts`) with a hard
split between REQUIRED core infra vars (DB, Redis, JWT secret, port) that fail startup if
missing, and OPTIONAL integration vars (GitHub App, AWS, GenAI) that are checked
per-feature via `isXConfigured()` helpers, never silently faked.

PostgreSQL schema (`db/migrations/0001_initial_schema.up.sql`): users, refresh_tokens,
github_connections, repositories, scans, scan_stages, analysis_results, findings,
finding_evidence, code_chunks (pgvector), ai_runs, ai_tool_calls, patches,
validation_runs, pull_requests. Repository pattern (`db/repositories/*`) wraps raw `pg`
queries with typed helpers; no ORM.

Full REST API: JWT auth (access + refresh tokens, bcrypt password hashing) + RBAC
(admin/member/viewer), GitHub OAuth login, GitHub webhook ingestion (HMAC-SHA256
signature verification via `crypto.timingSafeEqual`), repositories/scans/findings/
patches/pull-requests CRUD, `/health` and `/api/system/status`.

## Phase 3 — C++ Analysis Engine (Core Passes + gRPC Server)

Native C++17 engine (`engine/`), built with CMake against system `libprotobuf`/`libgrpc++`
(no vendored deps). Implements real DSA, not toy stubs:

- Iterative stack-based DFS repository walker (`repo_walker.cpp`)
- Tarjan's SCC algorithm for circular-dependency detection (`tarjan_scc.cpp`)
- Aho-Corasick multi-pattern automaton for security-rule scanning (`aho_corasick.cpp`)
- An LRU cache (`lru_cache.hpp`) used by the orchestrator for repeated-file lookups
- Cyclomatic-complexity scoring (`complexity_scanner.cpp`)
- A heuristic call graph builder (`call_graph.cpp`) and dependency graph (`dependency_graph.cpp`)
- Function/class span extraction (`function_spans.cpp`)

Exposed over gRPC (`proto/analysis.proto`: `AnalyzeRepository`, `HealthCheck`) via
`server_main.cpp`. 14 unit tests (`ctest`) cover the Aho-Corasick automaton, the
dependency graph, the LRU cache, and Tarjan's algorithm.

## Phase 3→4 Bridge — Node ↔ C++ Engine gRPC Integration

Backend gRPC client (`grpc/engineClient.ts`, `@grpc/grpc-js` + `@grpc/proto-loader`)
calls the engine's `AnalyzeRepository` RPC and maps its response into the
`analysis_results` / `findings` tables. `checkEngineHealth()` backs the engine row on
`/api/system/status` with a real `HealthCheck` RPC — an unreachable engine reports
`down`, never a fabricated `up`.

## Phase 4 — Pipeline Workers (Ingestion → Analysis → Embedding → AI → Validation → PR)

Redis + BullMQ across six queues (`aegis-ingestion`, `aegis-analysis`, `aegis-embedding`,
`aegis-ai-remediation`, `aegis-validation`, `aegis-pr-creation`), one worker process
(`src/worker.ts`) consuming all of them:

- **Ingestion** (`ingestionWorker.ts` / `ingestionService.ts`): downloads a repository
  tarball from GitHub, extracts it to a local snapshot directory, records the path for
  later stages.
- **Analysis** (`analysisWorker.ts` / `analysisService.ts`): calls the C++ engine over
  gRPC against that snapshot, persists structural results + findings.
- **Embedding** (`embeddingWorker.ts` / `embeddingService.ts` / `codeChunker.ts`): chunks
  the repository into embeddable units (whole-file or per-function chunks), embeds each
  batch via the configured GenAI provider (`embeddingClient.ts`), stores vectors in
  `code_chunks` (pgvector, HNSW cosine-similarity index).
- **AI remediation** (`aiRemediationWorker.ts` / `remediationService.ts`): user-triggered
  per finding (`POST /api/findings/:id/remediate`). Runs a pgvector kNN RAG retrieval
  (`findSimilarCodeChunks`) for context, then calls the GenAI chat-completion API
  (`remediationClient.ts`) to produce a structured `{reasoning, diff, summary}` patch.
  Every step (RAG retrieval, patch generation) is recorded as an auditable `ai_tool_calls`
  row under an `ai_runs` row — a full investigation trace, not a black box.
- **Validation** (`validationWorker.ts` / `validationService.ts` / `sandboxRunner.ts`):
  applies a generated patch to an isolated copy of the repository snapshot and re-runs the
  real build + test suite + a fresh pass of the C++ engine, with CPU/memory/process/
  network limits (see `.env`'s `SANDBOX_*` vars). Only a passing validation run advances a
  patch toward PR creation.
- **PR creation** (`prCreationWorker.ts` / `prCreationService.ts`): for a validated patch,
  creates a branch, commits the diff, and opens a real GitHub pull request via the
  Octokit REST client (`githubApiService.ts`).

Every stage publishes live WebSocket events (`ws/scanEventBus.ts` + `ws/server.ts`,
Socket.IO) consumed by the frontend's `useScanEvents` hook so the UI reflects pipeline
progress in real time.

## GenAI Provider

The GenAI remediation agent and the embedding pipeline use Google's **Gemini** models
(free tier) through Gemini's OpenAI-compatible endpoint
(`https://generativelanguage.googleapis.com/v1beta/openai`), so the existing `openai` npm
client works completely unmodified — only `OPENAI_BASE_URL`/`OPENAI_API_KEY`/
`OPENAI_CHAT_MODEL`/`OPENAI_EMBEDDING_MODEL` in `.env` point at Gemini instead of OpenAI.
Embeddings are requested with `dimensions: 1536` to match the `code_chunks.embedding
vector(1536)` column. No OpenAI account or key is used anywhere in this project.

## Storage

- **PostgreSQL** (with the `pgvector` extension) — all relational data + embeddings.
- **Redis** — BullMQ queues, pub/sub for WebSocket fan-out.
- **AWS S3** (optional) — best-effort repository-snapshot archival + presigned downloads;
  if unconfigured, every S3-backed route returns a clean 503, never a crash or a fake URL.

## Testing

Automated test suites exercising real implementation code (not mocks of the system under
test): backend (Vitest + Supertest), frontend (Vitest + React Testing Library), engine
(`ctest`). Run via `npm test` in `backend/` and `frontend/`, and `ctest` inside
`engine/build/`.

## Docker / CI

Multi-stage `Dockerfile`s for `backend/`, `frontend/`, `engine/`; `docker-compose.yml`
orchestrates Postgres, Redis, the engine, the backend API, the backend worker, and the
frontend (nginx). `.github/workflows/ci.yml` runs lint/typecheck/test for backend +
frontend, build + test for the engine, and an image-build check for all three
Dockerfiles on every push/PR.

## Sandbox reset recovery + worker "unhealthy" fix

Full end-to-end verification pass after a sandbox reset (fresh, no apt packages,
no node_modules, no build output):

- `bash scripts/dev-recover.sh` installs Postgres 17 + pgvector, Redis, cmake/
  protobuf/grpc apt packages, recreates `.env`, installs backend+frontend
  `node_modules`, runs DB migrations, builds the backend (`tsc`, 0 errors),
  builds the C++ engine (0 errors, 14/14 `ctest` passing), and now **also
  builds the frontend** (`tsc -b && vite build`, 0 errors) — this step was
  previously missing, which left `frontend/dist` absent and made the
  `aegis-frontend` PM2 app (`vite preview`) 404 on every route after a fresh
  recovery.
- **Root-caused and fixed the "worker unhealthy" report**: `backend/Dockerfile`
  is reused for both the `aegis-backend` (API, `node dist/index.js`) and
  `worker` (BullMQ consumer, `node dist/worker.js`) containers, but its single
  `HEALTHCHECK` unconditionally curled `GET /health` on `BACKEND_PORT` —  the
  worker process never binds that port, so Docker always reported the worker
  container unhealthy regardless of whether it was actually processing jobs
  correctly. Fixed with a real (non-fabricated) fix, not a bypass:
  - Added `WORKER_HEALTH_PORT` (default 4001) config var.
  - New `backend/src/services/workerHealthServer.ts`: a minimal HTTP server
    started inside `worker.ts` that answers `GET /health` with real
    `checkDatabaseHealth()` / `checkRedisHealth()` / `checkEngineHealth()`
    results (never a hardcoded `{status:"ok"}`), closed gracefully on
    SIGTERM/SIGINT alongside the BullMQ workers.
  - New `backend/scripts/docker-healthcheck.cjs`, invoked by the Dockerfile's
    `HEALTHCHECK`, which probes whichever real `/health` route the container
    actually serves via the `HEALTHCHECK_TARGET=api|worker` env var (set per
    service in `docker-compose.yml`); falls back to probing both ports if
    unset, so it is never a fabricated always-pass.
  - `docker-compose.yml`'s `worker` service now sets `HEALTHCHECK_TARGET=worker`
    + `WORKER_HEALTH_PORT`, and exposes port 4001.
- Fixed a real frontend test regression: the Phase-"premium SaaS redesign"
  commit changed `DevCredit.tsx`'s visible text from "Made by Manish" to
  "Crafted by Manish" without updating `Footer.test.tsx`, which still asserted
  the original text (also the documented requirement in this very file, rule
  #4 above) — reverted the component text to "Made by Manish" so the documented
  single-author-attribution rule and the test agree.
- Full verification result — **0 errors across the whole stack**:
  - Backend: `tsc` build 0 errors; `npm test` → 60/60 Vitest+Supertest tests pass.
  - Frontend: `tsc -b && vite build` 0 errors; `npm test` → 26/26 Vitest+RTL
    tests pass (after the DevCredit fix above).
  - Engine: CMake build 0 errors; `ctest`/`aegis_core_tests` → 14/14 pass.
  - PM2: all four apps (`aegis-backend`, `aegis-ingestion-worker`,
    `aegis-engine`, `aegis-frontend`) report `online`; worker's own
    `GET :4001/health` now returns real `{database:true,redis:true,engine:true}`.
  - Live E2E smoke test against the running stack: `/health`, worker
    `/health`, `/api/system/status` (api/database/redis/engine all `up`),
    frontend `/` (200), `POST /api/auth/register` + `POST /api/auth/login`
    (real bcrypt+JWT flow, real Postgres row), engine gRPC TCP port 50051
    reachable — all real, no mocked responses.

## Known limitations / hardening backlog

- WebSocket room subscription is currently gated by a valid JWT only, not yet by verified
  per-repository ownership at subscribe time.
- The GitHub App installation flow exists as scaffolding (`GITHUB_APP_*` vars) but the
  OAuth login flow is the one exercised end-to-end; App-based ingestion is not yet wired.
- The engine's gRPC contract passes a `repo_path` and assumes engine + backend share a
  filesystem (or a future engine-side fetch) — see `docs/DECISIONS.md` ADR-1 for the
  intended path to genuine multi-host horizontal scaling.
