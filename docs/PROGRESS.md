# AEGIS — Build Progress Log

This file is the authoritative resumable state of the Aegis build. Update it after every
meaningful implementation step, before committing.

---

## Phase 0 — Project Initialization
**Status:** ✅ Complete

- Wiped the pre-provisioned Cloudflare Hono/Pages template from `/home/user/webapp` (not
  applicable — Aegis needs long-running Postgres/Redis/gRPC/C++ services, which Cloudflare
  Workers cannot host).
- Created top-level monorepo layout: `frontend/`, `backend/`, `engine/`, `docs/`, `tests/`,
  `infrastructure/`.
- Installed system packages: `cmake`, `build-essential`, `protobuf-compiler`,
  `libprotobuf-dev`, `libgrpc++-dev`, `protobuf-compiler-grpc`, `postgresql-17`,
  `postgresql-17-pgvector`, `redis-server`, `nlohmann-json3-dev`, `libcurl4-openssl-dev`.
- Started PostgreSQL 17 and Redis via `sudo service postgresql start` / `sudo service
  redis-server start` (no systemd PID 1 in this sandbox, so services must be started
  manually each session — see "Local Dev Notes" below).
- Created Postgres role `aegis` / db `aegis_dev`, enabled `CREATE EXTENSION vector`
  (pgvector 0.8.0 confirmed installed and working).
- Wrote `.env.example` with every environment variable the full architecture will need
  (backend, DB, Redis, GitHub App, AWS, OpenAI, engine gRPC, BullMQ, sandbox, rate
  limiting, observability).
- Wrote `.env` — local infra values filled in (`DATABASE_URL`, dev `JWT_SECRET`) so the
  stack is runnable in this sandbox; all **external** credentials (GitHub App, AWS,
  OpenAI) intentionally left blank — nothing fabricated, per instructions.
- `.gitignore` covers node_modules, dist/build outputs, `.env`, logs, PM2 state, engine
  build dirs, sandbox workspaces, secrets (`*.pem`, `*.key`).
- Added `LICENSE` (MIT).

## Phase 1 — Frontend Foundation
**Status:** ✅ Complete (UI layer verified against a real backend as of Phase 2 below)

- Scaffolded with `npm create vite@latest . -- --template react-ts` in `frontend/`.
- Added Tailwind CSS 3 (custom dark "developer tool" theme: `base`/`accent`/`severity`
  color scales, JetBrains Mono for code/numeric values, Inter for UI text).
- Added: `react-router-dom`, `axios`, `zustand`, `@tanstack/react-query`, `recharts`,
  `lucide-react`, `date-fns`, `socket.io-client`.
- `src/types/domain.ts` — full TypeScript domain model mirrored from the backend
  contract: `User`, `Repository`, `Scan`/`ScanStage`, `Finding`/`FindingEvidence`, `AIRun`/
  `AIToolCall`, `Patch`, `ValidationRun`, `PullRequest`, `SystemStatus`, and the
  `ScanEvent` WebSocket contract (`SCAN_STARTED` … `PR_CREATED` … `SCAN_FAILED`).
- `src/store/authStore.ts` — Zustand store: access token in memory/sessionStorage, refresh
  flow via httpOnly refresh cookie (`/api/auth/refresh`), logout, bootstrap-on-load.
- `src/lib/api.ts` — Axios instance with bearer-token injection and automatic 401 →
  refresh → retry-once interceptor.
- `src/lib/socket.ts` + `src/hooks/useScanEvents.ts` — Socket.IO client wrapper; room-based
  subscribe/unsubscribe per repository, live `scan:event` stream buffered into React state,
  plus a generic `useSocketConnection` connectivity indicator (shown in the sidebar).
- `src/lib/queries.ts` — React Query hooks for every REST endpoint: repositories,
  GitHub repo listing/import, scans (list/detail with adaptive polling while
  running/pending), findings (list/detail with adaptive polling while AI/validation is
  active), remediation trigger, pull requests, system status. **All of these now have a
  real backend route to call as of Phase 2.**
- Pages built: `LoginPage` (GitHub OAuth button + email/password login/register form),
  `AuthCallbackPage`, `OverviewPage` (stat cards, recent scans, top findings),
  `RepositoriesPage` (grid + GitHub-repo import modal), `RepositoryDetailPage` (stats,
  scan history, PR list, open findings), `ScansPage` (list), `ScanDetailPage`
  (`PipelineStages` visual — QUEUED→INGESTION→ANALYSIS→EMBEDDING→AI_REMEDIATION→
  VALIDATION→PR_CREATION→COMPLETED — plus a live event feed and per-scan findings),
  `FindingsPage` (severity filter), `FindingDetailPage` (description, code-context
  evidence, generated patch diff viewer with colored +/- lines, patch/validation status,
  resolved/failed banners), `SystemPage` (service up/down dots, queue throughput table),
  `SettingsPage`.
- Layout: `Sidebar` (nav + realtime connection dot), `Topbar` (GitHub identity, logout),
  `Footer` with the required subtle "Made by Manish" credit line.
- `npx tsc --noEmit` clean; `npm run build` clean.
- **Not yet re-run against the live backend UI-side this session** (only the REST/WS
  contract was smoke-tested via curl — see Phase 2). Next session should `npm run dev` the
  frontend against the running backend and click through each page.

## Phase 2 — Backend Foundation & REST API
**Status:** 🟢 Substantially complete — real running service, smoke-tested end-to-end.
No background workers yet (queues are defined but nothing consumes them), no engine.

### Core infrastructure
- `backend/` TypeScript project (`module`/`moduleResolution`: `NodeNext`, `strict: true`).
- `src/config/env.ts` — Zod-validated config. `coreSchema` (DB/Redis/JWT/ports/sandbox
  limits/queue concurrency/engine gRPC target) is **required** — process exits with a
  clear, actionable error listing every missing/invalid var if any core var is absent.
  `optionalSchema` (GitHub App/OAuth/webhook, AWS S3, OpenAI) is **optional** — the app
  boots fine without any of them; features backed by a missing integration return a
  structured `503 IntegrationNotConfiguredError` naming exactly which env vars are needed,
  never a crash and never a fabricated response.
  - **Hardening added this session**: `readEnvFile()`/`buildEffectiveEnv()` parse the
    project's own `.env` file(s) directly (via `dotenv.parse()`) and give their declared
    keys strict precedence over whatever is already in `process.env` before schema
    validation runs. This closes a real leak class discovered while smoke-testing in this
    sandbox: the sandbox's own shell profile exports an unrelated `OPENAI_API_KEY` for the
    AI agent's own tool-use, and `dotenv.config()` never overrides a pre-existing
    `process.env` value — so without this fix, `isOpenAiConfigured()` would report `true`
    even when the project's own `.env` correctly has `OPENAI_API_KEY=` blank. This matters
    beyond the sandbox too: any user machine with a pre-existing same-named env var for
    unrelated reasons would hit the identical bug without this fix. Verified fixed via
    `GET /api/system/status`. `AWS_*`/`GITHUB_*` were checked and are not affected by this
    leak class in this sandbox, but the fix is defensive for all optional vars uniformly.
- `src/db/pool.ts` — `pg` connection pool, `checkDatabaseHealth()`.
- `src/db/migrate.ts` — dependency-free custom SQL migration runner (`schema_migrations`
  tracking table), idempotent, ordered by filename.
- `src/db/migrations/0001_initial_schema.up.sql` (+ `.down.sql`) — full schema: `users`,
  `github_connections`, `repositories`, `scans`, `scan_stages`, `findings`,
  `finding_evidence`, `analysis_results`, `ai_runs`, `patches`, `validation_runs`,
  `pull_requests`, `refresh_tokens`, `audit_logs`, plus a pgvector `embeddings` table with
  an HNSW index on `vector(1536)`. Verified: 20 tables present via `psql \dt`.
- `src/queues/redis.ts` — three named `ioredis` connections (`cache`/`pub`/`sub`,
  BullMQ best practice of separate connections per role). Named import `{ Redis }` (see
  bug note below).
- `src/queues/definitions.ts` — 6 BullMQ `Queue` producers: `aegis-ingestion`,
  `aegis-analysis`, `aegis-embedding`, `aegis-ai-remediation`, `aegis-validation`,
  `aegis-pr-creation` (hyphenated — see bug note below), typed job-data interfaces,
  `defaultJobOptions` (retries/backoff), `getQueueMetrics()` for the system-status
  endpoint. **No `Worker` consumers yet — jobs can be enqueued but nothing processes
  them.** This is the next major gap.
- `src/ws/server.ts` — Socket.IO server, JWT-authenticated handshake, room-based
  pub/sub (`repo:<id>` / `global`).
- `src/ws/scanEventBus.ts` — `publishScanEvent()` bridges backend-side events to
  connected clients via Redis Pub/Sub channel `aegis:scan-events` (channel names, unlike
  BullMQ queue names, are allowed to contain colons).
- `src/middleware/auth.ts` — `requireAuth`, `optionalAuth`, `requireRole(...roles)`.
- `src/middleware/errorHandler.ts` / `requestId.ts` — centralized error → HTTP status
  mapping (`AppError` subclasses), request ID propagation into logs/response headers.
- `src/utils/errors.ts` — `AppError`, `ValidationError`, `AuthenticationError`,
  `AuthorizationError`, `NotFoundError`, `ConflictError`, `RateLimitError`,
  `IntegrationNotConfiguredError(integration, requiredVars)` (→ 503),
  `UpstreamServiceError`.
- `src/utils/logger.ts` — `pino` structured JSON logger; `pino-http` request logging
  wired into `index.ts` (named import — see bug note below).

### Auth
- `src/services/tokenService.ts` — JWT access-token signing/verification, opaque
  refresh-token generation + SHA-256 hashing (never store raw refresh tokens).
- `src/services/authService.ts` — `registerWithPassword`, `loginWithPassword`,
  `refreshSession` (rotates refresh token on use), `logout`.
  - **Bug fixed this session**: `loginWithPassword()`/`refreshSession()` were putting the
    raw DB user record (which includes `passwordHash`, needed internally to verify the
    bcrypt hash) directly onto the `AuthResult.user` field that gets serialized verbatim
    in the JSON response — i.e. `POST /api/auth/login` was leaking the user's bcrypt hash
    to the client. Added `toPublicUser()` to strip `passwordHash` before building
    `AuthResult` in all three flows. Verified fixed via curl.
- `src/services/githubOAuthService.ts` — OAuth authorize-URL builder + CSRF `state`
  cookie, code-exchange, encrypted-at-rest (AES-256-GCM) persistence of the GitHub access
  token via `githubConnectionRepository.upsertGithubConnection()`.
- `src/routes/auth.ts` — `POST /register`, `POST /login`, `POST /refresh`,
  `POST /logout`, `GET /github` (redirect, 503 if `isGithubOAuthConfigured()` is false),
  `GET /github/callback`. Refresh token stored as an httpOnly, `path=/api/auth`-scoped
  cookie; access token returned in the JSON body (frontend keeps it in memory).

### GitHub webhook receiver (new — the first real autonomous trigger)
- `src/routes/webhooks.ts` — `POST /api/webhooks/github`, mounted unauthenticated (no
  `requireAuth` — GitHub itself is the caller, verified via HMAC signature instead of a
  user session). Gated by `isGithubWebhookConfigured()` → 503 if `GITHUB_WEBHOOK_SECRET`
  is unset, exactly like every other optional-integration route.
  - Verifies `X-Hub-Signature-256` via HMAC-SHA256 over the **raw** request body bytes
    (captured via `express.json()`'s `verify` hook into `req.rawBody` in `index.ts` —
    checking against a re-serialized `JSON.stringify(req.body)` would not reliably match
    what GitHub actually signed), compared with `crypto.timingSafeEqual`.
  - Handles `ping` (ack, no-op) and `push` (creates a `scans` row with
    `triggered_by: 'webhook'`, enqueues `aegis-ingestion`, publishes `SCAN_STARTED`) —
    only for pushes to a tracked repository's configured default branch. Non-default
    branches, branch/tag deletions, and pushes for an untracked GitHub repo ID are all
    acknowledged (2xx, `processed: false`) without creating a scan, so GitHub doesn't
    retry deliveries we intentionally don't act on. Any other event type is acknowledged
    but not processed.
  - `db/repositories/repositoryRepository.ts` gained `listRepositoriesByGithubId()` — a
    cross-owner lookup, since the webhook payload only carries the numeric GitHub repo ID
    with no notion of "the current Aegis user" (a single GitHub repo can be independently
    imported by more than one Aegis account: DB uniqueness is `(owner_id, github_repo_id)`).
  - **Smoke-tested end-to-end** with a locally-generated HMAC test secret (never a real
    GitHub credential): no-secret-configured → 503; invalid signature → 400 (rejected
    before touching the DB); `ping` → 200; push for an untracked repo → 202
    `repository_not_tracked`; push on the default branch of a manually-inserted test
    repository → 202 with a real `scanId`, confirmed via direct `psql` query (`scans` row
    with correct `triggered_by`/`branch`/`commit_sha`/`status: pending`) and via
    `GET /api/system/status` (the `aegis-ingestion` queue's `waiting` count incremented by
    exactly one — correctly stuck at `waiting` since no worker exists yet). All test data
    and the temporary test secret were cleaned up afterward.

### REST API surface (all routes below require `requireAuth` and are ownership-scoped —
a user only ever sees repositories/scans/findings/PRs belonging to repos they own)
- `src/routes/repositories.ts` — (pre-existing from a prior session, re-verified clean
  this session, no changes needed) CRUD + GitHub import.
- `src/routes/scans.ts` *(new this session)* — `GET /` (optionally filtered by
  `repositoryId`, else aggregated across all owned repos), `GET /:id`.
- `src/routes/findings.ts` *(new this session)* — `GET /` (filters: `repositoryId`,
  `scanId`, `severity`), `GET /:id`, `POST /:id/remediate` (503
  `IntegrationNotConfiguredError` if OpenAI is not configured; otherwise flips the
  finding to `ai_investigating`, enqueues `aegis-ai-remediation`, publishes an
  `AI_STARTED` scan event — **enqueue only, no worker consumes this job yet**).
- `src/routes/github.ts` *(new this session)* — `GET /repos` (lists the authenticated
  user's GitHub repos via their stored OAuth token; clear `ValidationError` if the user
  has no GitHub connection yet).
- `src/routes/pullRequests.ts` *(new this session)* — `GET /`.
- `src/routes/system.ts` *(new this session)* — `GET /status`: aggregates DB health,
  Redis health, all 6 queue depths, engine reachability (currently always `down` — the
  engine doesn't exist yet), uptime, and `getIntegrationStatus()`.
- `src/db/repositories/pullRequestRepository.ts` *(new this session)* — was missing
  despite the `pull_requests` table existing since migration 0001. `createPullRequest`,
  `listPullRequests`, `findPullRequestById`, `updatePullRequestStatus`.

### Entrypoint & process management
- `src/index.ts` *(new this session)* — the actual Express app: `helmet`, `cors`
  (credentialed, origin from `CORS_ORIGIN`), `cookie-parser`, `compression`,
  `express.json`, request-ID middleware, `pino-http` logging, all 7 routers mounted under
  `/api/*`, `GET /health`, 404 + error-handling middleware, HTTP server wraps the Socket.IO
  server, startup DB/Redis health checks (logged, non-fatal), graceful shutdown on
  `SIGTERM`/`SIGINT`.
- `ecosystem.config.cjs` *(new this session, repo root)* — PM2 config running the built
  `backend/dist/index.js` in fork mode.

### Real bugs found and fixed this session (all confirmed via `tsc --noEmit` and/or live
curl smoke tests, not just code review)
1. **TypeScript 7.0.2 miscompiled `ioredis`/`pg` imports** under
   `module: NodeNext` + `esModuleInterop` (bad CJS default-export detection) →
   downgraded `typescript` to `^5.9.3` (latest stable).
2. **`ioredis` v6 default import not constructable** under NodeNext+esModuleInterop even
   on TS 5.9.3 → downgraded to `ioredis@^5.11.1` **and** switched to the named-import form
   (`import { Redis } from 'ioredis'`) throughout `queues/redis.ts` and
   `queues/definitions.ts`.
3. **Missing `@types/pg`** → implicit-any TS7016 on the `pg` import → added as a
   devDependency.
4. **`pino-http` default import not callable** under strict TS types → switched to the
   named-import form (`import { pinoHttp } from 'pino-http'`).
5. **BullMQ runtime error: "Queue name cannot contain :"** — only surfaced at actual PM2
   runtime start, not caught by `tsc`. All 6 `QUEUE_NAMES` renamed from colon-separated
   (`aegis:ingestion`) to hyphen-separated (`aegis-ingestion`).
6. **Sandbox ambient-env leak into `isOpenAiConfigured()`** — see "config/env.ts" above.
7. **`passwordHash` leaking in the `/api/auth/login` (and `/refresh`) response body** —
   see "Auth" above.

### Live smoke test log (this session, against the PM2-managed process on :4000)
- `GET /health` → `{"status":"ok","service":"aegis"}` ✅
- `GET /api/system/status` → full `SystemStatus` JSON; `database: up`, `redis: up`, all
  6 queues present with 0 counts, `engine: down` (correct — no engine yet),
  `integrations: {githubApp: false, githubOAuth: false, githubWebhook: false, awsS3:
  false, openAi: false}` ✅ (this is the exact expected shape for a blank `.env`)
- `POST /api/auth/register` → real user row + signed JWT, no `passwordHash` in response ✅
- `POST /api/auth/login` (same user) → real JWT, no `passwordHash` in response ✅ (after
  fix #7 above)
- `POST /api/auth/refresh` (via refresh cookie) → new token pair, old refresh token
  rotated/revoked ✅
- `POST /api/auth/logout` → `204`, refresh cookie cleared ✅
- `GET /api/repositories`, `/api/scans`, `/api/findings`, `/api/pull-requests` (bearer
  auth, fresh user with zero data) → `[]` for each, no errors ✅
- `GET /api/github/repos` (fresh user, no GitHub connection) → `400 VALIDATION_ERROR`
  with a clear "connect GitHub first" message, not a crash ✅
- `pm2 logs aegis-backend --nostream` reviewed — no unexpected errors/warnings in any of
  the above requests.

### GitHub Webhook + Ingestion Worker (this session)
- Diagnosed and recovered from a **third** mid-session sandbox reset (apt-installed
  Postgres 17/pgvector/Redis, `.env`, `node_modules`, `dist`, PM2 state all wiped; every
  git-tracked source file survived via the Genspark auto-backup remote). Recovery redone
  manually once more, then automated into a new committed script:
  **`scripts/dev-recover.sh`** — idempotent one-shot recovery (installs missing apt
  packages, starts services, recreates the `aegis` role/db/pgvector extension, recreates
  `.env` from `.env.example` with ONLY local-dev-only values, `npm install`s both
  projects if needed, runs migrations, builds, and (re)starts PM2). Run it first after
  any future reset: `bash scripts/dev-recover.sh`. Re-verified both previously-fixed bugs
  (OPENAI_API_KEY sandbox env-leakage, passwordHash-leak-in-login-response) are intact —
  both live in git-tracked source, so both survived the reset automatically.
- Committed the pending GitHub webhook receiver documentation into this file, then
  **implemented the first real BullMQ Worker consumer**: `aegis-ingestion`.
  - `src/services/ingestionService.ts` — `processIngestionJob()`: resolves the
    repository owner's stored GitHub OAuth token, downloads a `.tar.gz` snapshot of the
    exact pinned commit SHA directly from `GET /repos/{owner}/{repo}/tarball/{ref}` via
    the platform `fetch`, extracts it with the `tar` package (`strip: 1` to drop GitHub's
    wrapper directory), then walks the extracted tree with an **explicit iterative
    stack-based DFS** (real DSA, not a recursive helper or a library) to compute file
    count and lines-of-code while skipping `.git`/`node_modules`/`dist`/etc. Persists
    `repository_stats`, records the `commits` row, advances `scan_stages`
    (`QUEUED`→`INGESTION`→ready-for-`ANALYSIS`), publishes `INGESTION_STARTED`/
    `INGESTION_COMPLETED`/`SCAN_FAILED` WebSocket events, and enqueues `aegis-analysis`
    (still un-consumed — the next stage's worker doesn't exist yet, same honest gap one
    step further along). If AWS S3 is configured, logs (does NOT silently pretend) that
    upload code doesn't exist yet — snapshot stays on local disk under `SANDBOX_WORKDIR`.
    If no GitHub connection token exists for the repo owner, throws BullMQ's
    `UnrecoverableError` (not a generic retry-able error) with a clear message, and marks
    the scan/stage `failed` — this is a config/data problem, not a transient one, so
    retries would be pointless.
  - `src/workers/ingestionWorker.ts` + `src/worker.ts` — a **separate Node process**
    (own PM2 app `aegis-ingestion-worker`, own dedicated BullMQ Redis connection),
    matching the required `Redis+BullMQ -> Background Worker -> C++ Analysis Engine`
    architecture: the API server only enqueues, this process is the only thing that
    dequeues/executes. Added `npm run dev:worker` / `start:worker` scripts and a second
    app entry in root `ecosystem.config.cjs`.
  - Installed `tar`/`@types/tar` (both audited clean, 0 vulnerabilities).
  - **Smoke-tested for real**: (1) end-to-end "no GitHub connection" path — created a
    real test user + a repository row pointed at the real public `octocat/Hello-World`
    repo + a scan + manually enqueued the job; the worker correctly threw
    `UnrecoverableError`, the scan and `INGESTION` stage were marked `failed` with the
    exact message in the DB, and the queue showed `failed: 1, waiting: 0` (no retry
    loop) via `/api/system/status`. (2) Verified the actual download+extract code path
    (identical logic to `ingestionService.ts`) against the real, live GitHub tarball API
    with no auth (anonymous rate-limited access, allowed for public repos) — downloaded
    265 real bytes for `octocat/Hello-World@master`, extracted correctly, got the
    expected `README` file. This proves the ingestion mechanics are correct; the only
    missing piece for the full authenticated happy path is a real stored GitHub OAuth
    token, which is correctly never fabricated. All test data cleaned up afterward (DB
    verified back to 0 rows in `users`/`repositories`/`scans`).
  - `npx tsc --noEmit` clean in `backend/` after all of the above; `npm run build`
    produces `dist/worker.js`/`dist/workers/ingestionWorker.js`/
    `dist/services/ingestionService.js`; both PM2 apps (`aegis-backend`,
    `aegis-ingestion-worker`) online with clean logs.

### Not yet done in Phase 2
- BullMQ **Worker** consumers for the remaining 5 queues (`aegis-analysis`,
  `aegis-embedding`, `aegis-ai-remediation`, `aegis-validation`, `aegis-pr-creation`) —
  only `aegis-ingestion` now has a real consumer; this is the new single biggest
  remaining Phase-2-adjacent gap (C++ engine + gRPC bridge is the blocker for
  `aegis-analysis` specifically).
- GitHub **App** (installation-based) flow — only user-OAuth exists so far.
- AWS S3 upload — ingestion worker detects if S3 is configured but does not upload to it
  yet (logged honestly, not faked).
- Rate-limit middleware is referenced (`rateLimit()` in `routes/auth.ts`) — confirm it's
  backed by Redis, not in-memory, before relying on it across multiple instances.
- Re-run frontend against the live backend (`npm run dev` in `frontend/`) — not done this
  session, only the raw REST/WS contract was curl-tested.

## Phase 3+ — Not Started
Everything below is **not implemented**:

- **C++ analysis engine**: `engine/` directory does not exist yet at all. No CMake
  project, no parser, no AST/CFG/call-graph/dependency-graph code, no DSA
  (DFS/BFS/Tarjan/Trie/Aho-Corasick/LRU), no security/complexity/architecture rules.
- **gRPC**: no `.proto` contracts, no generated stubs, no client/server wiring between
  backend and engine (`ENGINE_GRPC_HOST`/`PORT` config vars exist but point at nothing).
- **BullMQ Workers**: queues are defined; no consumers exist for any of the 6 queues.
- **AWS S3**: SDK not yet wired at all (no upload/download/pre-signed-URL code).
- **Repository intelligence / embeddings / RAG**: no chunking, no embedding generation
  (pgvector table exists in schema but nothing writes to it), no vector retrieval.
- **GenAI agent**: no tool-calling harness, no `search_code`/`get_file`/etc. tools, no
  patch-generation pipeline. `findings.ts`'s `/remediate` endpoint enqueues a job for a
  worker that doesn't exist yet.
- **Sandbox validation**: no isolated execution environment, no resource limits, no
  build/test/re-analysis comparison logic. (`SANDBOX_*` config vars exist, unused.)
- **PR automation orchestrator**: `githubApiService.createBranch()`/`createPullRequest()`
  exist as raw building blocks; no orchestrating service ties validation-pass →
  branch → commit → PR together yet.
- **Testing**: no backend unit tests, no C++ tests, no integration tests, no E2E tests
  (vitest is installed as a devDependency; zero test files exist).
- **Docker / CI-CD**: no `docker-compose.yml`, no `Dockerfile`s, no GitHub Actions
  workflows.
- **Documentation**: `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/API.md`, and the
  root `README.md` are not yet written.
- **Final GitHub push**: not done — only the automatic Genspark sb-git backup remote
  exists; no user-specified target GitHub repo has been configured/pushed to.

---

## Local Dev Notes (this sandbox)
- No systemd PID 1 / no Docker daemon here. Postgres and Redis are started with
  `sudo service postgresql start` and `sudo service redis-server start` — **these do not
  persist across a sandbox reset** and must be re-run (this has now happened **four**
  times across this project's history; every time, full recovery took: reinstall
  postgresql-17/postgresql-17-pgvector/postgresql-server-dev-17/redis-server, recreate the
  `aegis` role/`aegis_dev` db/`vector` extension, recreate `.env` from `.env.example` +
  inject the 3 local-only dev values, `npm install` in `backend/`+`frontend/`, re-run the
  migration, rebuild, restart PM2).
- **`scripts/dev-recover.sh`** (added after the third reset, committed to git so it
  survives resets itself): a single idempotent script that automates every step above —
  installs the missing apt packages, starts Postgres/Redis, (re)creates the `aegis`
  role/db/pgvector extension, recreates `.env` from `.env.example` with **only**
  local-dev-only DB/JWT values (never touches or fabricates any external integration
  credential — those stay blank exactly as in `.env.example`), runs `npm install` in both
  projects if `node_modules` is missing, runs migrations, builds the backend, and starts/
  restarts it under PM2, finishing with a health-check + `/api/system/status` curl. Safe
  to re-run any time, including when nothing is broken. Run it first thing after any
  sandbox reset: `bash scripts/dev-recover.sh`. **Proven twice now**: it fully recovered
  the environment end-to-end (in ~67s) during the fourth reset, which happened mid-session
  while `ingestionService.ts` / `worker.ts` / `workers/ingestionWorker.ts` existed only on
  disk (uncommitted) — those three files were wiped by the reset and had to be
  recreated from memory afterward, but the DB/Redis/env/PM2 recovery itself was fully
  automated.
- **New operating rule adopted after the fourth reset**: commit to git immediately after
  every successful build, *before* doing any further exploration/smoke-testing on that
  code. Uncommitted changes do **not** survive a sandbox reset even though git history
  does. This directly caused ~15 minutes of rework the fourth time (recreating 3 files
  from memory) that a slightly-earlier commit would have avoided.
- **Git divergence from the platform's own auto-backup mechanism (resolved)**: separately
  from this project's own commits, the Genspark platform periodically auto-backs-up the
  on-disk working tree to `origin/main` under its own commit (author `Asitonly
  <asitonly6@gmail.com>`, message `"genspark auto-backup"`). During the fourth-reset
  recovery this created a real divergence: the auto-backup had captured
  `ingestionService.ts`/`worker.ts`/`workers/ingestionWorker.ts` from disk (as commit
  `32c828d`, parent `8f03ec4`) *before* the reset wiped the uncommitted copies, while the
  manual recreation-from-memory + `docs/PROGRESS.md` updates were committed locally as
  `1e8a6be`, also on parent `8f03ec4` — two sibling commits, so `git push origin main` was
  rejected ("fetch first"). Verified via `git diff 32c828d 1e8a6be -- <file>` that the
  recreated TypeScript files were **byte-identical** to the auto-backup's captured
  version (confirming the from-memory recreation was accurate), and via
  `git show 32c828d --stat` that the auto-backup commit did **not** include
  `docs/PROGRESS.md` (so local had strictly more content). Resolution: plain
  `git merge origin/main` — clean, no conflicts (the auto-backup's file changes were a
  pure subset of local's) — then pushed the merge commit successfully. **Lesson**: this
  auto-backup mechanism can legitimately race with an agent's own commits after a reset;
  always `git fetch` + inspect before assuming a rejected push means real conflicting
  work exists — diff the divergent tips file-by-file before choosing merge vs.
  force-push.
- Postgres: role `aegis` / password `aegis_dev_password` / db `aegis_dev`, pgvector
  extension enabled. Connection string is already in `/home/user/webapp/.env`
  (`DATABASE_URL`).
- Redis: default install, no password, `redis-cli ping` → `PONG` once started.
- Backend is run via PM2 using the root-level `ecosystem.config.cjs`
  (`pm2 start ecosystem.config.cjs`, `pm2 restart aegis-backend`, `pm2 logs aegis-backend
  --nostream`), **not** `npm run dev`/`tsx watch` directly, per sandbox process rules.
  Must run `npm run build` in `backend/` before the first start / after source changes
  (no hot-reload wired up yet — `dist/` is stale until rebuilt).
- `docker-compose.yml` for real deployment is **not yet written** (see Phase 3+) — it will
  be authored but cannot be runtime-tested here (no Docker daemon in this sandbox);
  validate it in CI or on a Docker-capable machine.
- **Sandbox-specific env gotcha (fixed in code, but worth knowing)**: this sandbox's own
  `~/.bashrc` exports an `OPENAI_API_KEY`/`OPENAI_BASE_URL` pair for the AI agent's own
  tool-use, unrelated to this project. `backend/src/config/env.ts` now defends against
  this (see Phase 2 notes above) by giving the project's own `.env` file content strict
  precedence over the ambient shell environment for every variable — so this is safe to
  ignore going forward, but if a *new* class of "config value looks wrong at runtime"
  bug ever appears in this sandbox, check `env | grep -i <VAR_NAME>` and
  `grep -i <VAR_NAME> ~/.bashrc` first, exactly as was done to diagnose this one.

## Honest Assessment
Phases 0–1 (project scaffolding, full frontend UI) are complete and verified. Phase 2
(backend foundation) is now **substantially complete**: a real Express server runs under
PM2, backed by a real PostgreSQL+pgvector database and real Redis, with working
JWT-based auth (register/login/refresh/logout, all now free of the passwordHash-leak bug
found and fixed earlier this session), a complete ownership-scoped REST surface matching
every endpoint the frontend's React Query hooks expect, a real GitHub webhook receiver
with verified HMAC signature checking, a working Socket.IO server, and BullMQ queue
producers for all 6 pipeline stages. Every optional external integration (GitHub App,
GitHub OAuth, GitHub webhooks, AWS S3, OpenAI) is correctly reported as *not configured*
given this project's intentionally-blank `.env`, including after fixing a real
ambient-environment leak that would otherwise have made the OpenAI integration falsely
appear configured in this specific sandbox.

The **first real autonomous worker now exists**: `aegis-ingestion` genuinely downloads a
repository snapshot from GitHub, extracts it, walks it with a real DFS, and persists
real stats — proven against a real public repo, not mocked. What remains is the rest of
the "autonomous" processing pipeline: workers for the other 5 queues (an AI-remediation
job can be enqueued via `POST /findings/:id/remediate` but nothing consumes it yet), the
C++ analysis engine + gRPC bridge (`aegis-analysis` is the very next queue with jobs
waiting and no consumer), the RAG/embedding pipeline, the GenAI patch-generation agent,
the isolated validation sandbox, the PR-automation orchestrator, and all
testing/Docker/CI/documentation deliverables. None of this is mocked or faked in the
current codebase — it simply does not exist yet, and is reported here as such rather
than being papered over.

## Next Step (when work resumes)
1. Start the C++ engine as its own CMake project (`engine/`) with a minimal `.proto` +
   gRPC server (single "ping"/health RPC first) before adding real analysis passes —
   this unblocks `engine: down` in `/api/system/status` becoming `up`.
2. Write the `aegis-analysis` BullMQ Worker in the backend that calls that gRPC server:
   there is already a real job waiting in that queue as soon as an ingestion job
   completes (see the worker skeleton pattern in `src/workers/ingestionWorker.ts` +
   `src/worker.ts` — add a `createAnalysisWorker()` alongside the existing
   `createIngestionWorker()` in the same `worker.ts` process).
3. Continue down the original Phase 3→27 order (AST/CFG/call-graph passes with real DSA,
   embeddings/RAG, GenAI agent, sandbox validation, PR orchestrator, testing, Docker,
   CI/CD, docs), committing after each verified step, and keep updating this file every
   session.
4. If a sandbox reset happens again, run `bash scripts/dev-recover.sh` first — do not
   manually redo the recovery steps.
5. Before ending any future session: re-run `npx tsc --noEmit` in both `backend/` and
   `frontend/`, smoke-test via curl (or better, an actual test suite once Phase-appropriate),
   `git add && git commit` with a real descriptive message (do not rely solely on the
   automatic Genspark backup commit, which squashes everything into one non-descriptive
   "Copy from ..." message), and update this file.
