# AEGIS — System Architecture

AEGIS ("Autonomous AI Software Engineering & Code Remediation Platform") is
a real, working pipeline that watches a GitHub repository, statically
analyzes every push with a native C++ engine, generates AI-authored patches
for the findings it surfaces, validates those patches in an isolated
sandbox, and — only if validation succeeds — opens a real pull request back
on GitHub. This document describes how the pieces fit together and why key
design decisions were made; for a route-by-route API contract see
`docs/API.md`, and for a numbered log of individual decisions see
`docs/DECISIONS.md`.

## 1. End-to-end pipeline

```
 GitHub repo                                                         GitHub repo
    |  git push                                                          ^
    v                                                                    |  PR opened
 GitHub Webhook  ─────────────────────────────────────────────────────────┘
 (X-Hub-Signature-256, HMAC-SHA256, timingSafeEqual)
    |
    v
 Backend API (Express + TypeScript)  <───── React/TS/Tailwind Frontend
    |  POST /api/webhooks/github            (REST + Socket.IO, live scan status)
    |  verifies signature, resolves tracked repo(s), creates Scan row
    v
 PostgreSQL (+ pgvector)              <───────┐
    |  scans / findings / patches /            |  vector similarity search
    |  pull_requests / repositories /           |  over embedded code chunks
    |  github_connections / ...                 |  (RAG retrieval, stage 4)
    v                                            │
 Redis + BullMQ  ── 6 queues, one BullMQ Worker process ("aegis-ingestion-worker")
    |               consumes all of them in-process:
    |
    ├─ aegis-ingestion    : clone/checkout the pushed commit, extract to
    |                       SANDBOX_WORKDIR, best-effort archive+upload
    |                       snapshot to S3, enqueue aegis-analysis
    |
    ├─ aegis-analysis     : gRPC call to the C++ Analysis Engine ───────┐
    |                       (AnalyzeRepository RPC) → persists Finding   │
    |                       rows, dependency/call graphs; enqueues       │
    |                       aegis-embedding                              │
    |                                                                    │
    ├─ aegis-embedding    : chunks changed/flagged source files, calls   │
    |                       OpenAI embeddings API, stores vectors in     │
    |                       pgvector for later RAG retrieval             │
    |                                                                    │
    ├─ aegis-ai-remediation : RAG (pgvector similarity search over code  │
    |                       chunks) + GenAI agent (OpenAI chat           │
    |                       completions) generates a unified diff patch │
    |                       for one Finding; enqueues aegis-validation   │
    |                                                                    │
    ├─ aegis-validation   : applies the patch in an ISOLATED SANDBOX     │
    |                       (fresh checkout, resource-limited process:   │
    |                       CPU/memory/timeout/no-network — see          │
    |                       SANDBOX_* env vars), runs build + tests,     │
    |                       re-runs the C++ engine on the patched tree   │
    |                       to confirm the finding is actually resolved  │
    |                       and no new findings were introduced;         │
    |                       enqueues aegis-pr-creation on success        │
    |                                                                    │
    └─ aegis-pr-creation  : creates a branch via the GitHub API, commits │
                            the validated patch, opens a Pull Request    │
                                                                          │
                                                                          v
                                                          C++ Analysis Engine
                                                          (native gRPC server,
                                                           port 50051, Protobuf)
```

Every stage publishes a structured event (`SCAN_STARTED`,
`ANALYSIS_COMPLETE`, `AI_PATCH_GENERATED`, `VALIDATION_COMPLETE`,
`PR_CREATED`, ...) to a Redis Pub/Sub channel
(`backend/src/ws/scanEventBus.ts`), which the backend's Socket.IO server
fans out to WebSocket clients subscribed to `repo:<id>` or `global` rooms —
this is what lets the frontend show live scan status without polling. See
`docs/API.md` for the full WebSocket contract.

## 2. Component map

| Component | Tech | Responsibility |
|---|---|---|
| `frontend/` | React 18 + TypeScript + Vite + Tailwind CSS | Repository import, scan history, live scan status (WebSocket), findings/patches/PR review UI, system status dashboard. Built as a static SPA — see `frontend/Dockerfile` + `nginx.conf`. |
| `backend/` | Node.js + TypeScript + Express | REST API, GitHub OAuth/webhook ingress, JWT auth + RBAC, BullMQ job producer, Socket.IO server, gRPC client to the engine, S3/OpenAI/GitHub API integrations. |
| `backend/src/worker.ts` | Node.js (same codebase, separate process) | BullMQ consumer running all 6 queue workers in-process (`aegis-ingestion-worker` in `ecosystem.config.cjs` / the `worker` service in `docker-compose.yml`). |
| `engine/` | C++17 + CMake + gRPC/Protobuf | Native static-analysis engine: file walk, dependency graph, cycle detection, security pattern scanning, complexity scoring, call graph. See §3. |
| PostgreSQL 17 + pgvector | Managed relational store | Durable state for every domain entity (`backend/src/db/migrations/0001_initial_schema.up.sql`) plus vector columns for RAG embedding similarity search. |
| Redis 7 + BullMQ | Queue + Pub/Sub | Job queues for the 6 pipeline stages (`backend/src/queues/definitions.ts`) and the event bus backing live WebSocket updates. |
| AWS S3 | Object storage | Best-effort archival of each scan's extracted repository snapshot (`backend/src/services/s3Service.ts`); presigned download URLs, never proxied through Node. |
| GitHub (App/OAuth/Webhooks/REST) | External | Source of truth for repositories; the pipeline's trigger (webhook) and its output (pull request). |
| OpenAI | External | Embeddings (RAG retrieval) + chat completions (patch-generation agent). |

## 3. C++ Analysis Engine — real DSA, not pseudo-code

`engine/` is a genuine native binary (`aegis_engine_server`, gRPC server on
port 50051) built with CMake against **system-installed** `libprotobuf`/
`libgrpc++` (no vendored/fetched deps — see ADR-1 in `docs/DECISIONS.md`
and `engine/CMakeLists.txt`). Its core library (`aegis_core`, unit-tested in
isolation via `ctest` / `aegis_core_tests`, 14 passing tests) implements:

| Algorithm | File | Used for |
|---|---|---|
| DFS / BFS repository walk | `src/repo_walker.cpp` | Enumerating source files, building the initial file graph, skipping ignored paths (`.git`, `node_modules`, etc.) |
| Dependency graph construction | `src/dependency_graph.cpp` | Parsing import/include statements into a directed file-level graph (bare package imports intentionally ignored — see `tests/test_dependency_graph.cpp::test_ignores_bare_package_imports`) |
| Tarjan's strongly-connected-components | `src/tarjan_scc.cpp` | Detecting circular dependencies among files in the dependency graph (`DependencyCycle` in the gRPC response) |
| Aho-Corasick multi-pattern matching | `src/aho_corasick.cpp` | Single-pass security-pattern scanning (`security_scanner.cpp`) against many rule signatures simultaneously, rather than N sequential regex passes |
| LRU cache | `include/aegis/lru_cache.hpp` | Bounded-memory caching of parsed-file / hashing results during a single analysis run (`hashing.cpp`) |
| Cyclomatic complexity scoring | `src/complexity_scanner.cpp` | Per-function complexity findings (branch/loop/condition counting over extracted function spans) |
| Heuristic call graph | `src/call_graph.cpp` | Function-level `caller -> callee` edges surfaced in `AnalyzeRepositoryResponse.call_graph` |
| Orchestration | `src/analysis_orchestrator.cpp` | Wires the above into the single `AnalyzeRepository` RPC handler (`src/server_main.cpp`) |

The engine reads the already-extracted repository snapshot from a local
filesystem path passed in the RPC request (`repo_path`) rather than
receiving file bytes inline over gRPC — see ADR-1 in `docs/DECISIONS.md`
for why, and what changes for a distributed (multi-host) deployment.

### gRPC contract (`engine/proto/analysis.proto`)

```protobuf
service AnalysisEngine {
  rpc HealthCheck(HealthCheckRequest) returns (HealthCheckResponse);
  rpc AnalyzeRepository(AnalyzeRepositoryRequest) returns (AnalyzeRepositoryResponse);
}
```

`AnalyzeRepositoryRequest { scan_id, repository_id, repo_path }` →
`AnalyzeRepositoryResponse { engine_version, file_count, function_count,
class_count, duration_ms, dependency_graph[], call_graph[],
circular_dependencies[], findings[] }`. Each `Finding` carries a `category`
(`SECURITY | COMPLEXITY | ARCHITECTURE`), `severity`
(`CRITICAL..INFO`), source location, CWE reference where applicable, a
confidence score, and a stable `fingerprint` for cross-scan de-duplication
(intentionally a *different* algorithm/purpose than the backend's own
`findings.fingerprint` DB column — see ADR-2 in `docs/DECISIONS.md`).

The Node backend calls this RPC exclusively from
`backend/src/grpc/engineClient.ts` via `@grpc/grpc-js` +
`@grpc/proto-loader` (dynamic proto loading, no separate JS codegen step
needed) — the frontend never talks to the engine directly.

## 4. Data model (PostgreSQL)

Defined in `backend/src/db/migrations/0001_initial_schema.up.sql`. Core
entities and their relationships:

```
users ──1:N── github_connections (per-user OAuth token, encrypted at rest)
users ──1:N── repositories (ownerId)
repositories ──1:N── scans (repositoryId)
scans ──1:N── findings (scanId)      -- one row per Finding from the engine
findings ──1:N── patches (findingId) -- one row per AI-generated diff attempt
patches ──1:N── validation_runs (patchId) -- one row per sandbox build+test attempt
patches ──1:1── pull_requests (patchId, nullable until PR is opened)
scans ──1:N── code_chunks (scanId)   -- embedded chunks for RAG (pgvector column)
```

Every list/get route in the backend enforces ownership by walking this
chain back up to `repositories.ownerId` and comparing against the
authenticated caller's user id (see `docs/API.md` §Roles) — there is no
route that returns another user's data.

## 5. Security & reliability posture

- **Webhook authenticity**: every inbound GitHub webhook is verified via
  HMAC-SHA256 over the *raw* request body using `crypto.timingSafeEqual`
  (not `===`, to avoid a timing side-channel) — see
  `backend/src/routes/webhooks.ts::verifyGithubSignature` and its dedicated
  unit tests (`webhooks.test.ts`).
- **AuthN/AuthZ**: JWT access tokens (short TTL) + httpOnly refresh-token
  cookies; `requireAuth`/`optionalAuth`/`requireRole` middleware
  (`backend/src/middleware/auth.ts`); `UserRole = 'admin' | 'member' |
  'viewer'`.
- **No fabricated integration success**: every route that depends on an
  external credential (GitHub OAuth/App/webhook secret, AWS S3, OpenAI)
  checks `backend/src/config/env.ts`'s `isXConfigured()` helpers *before*
  attempting the call and throws `IntegrationNotConfiguredError` → HTTP 503
  with a clear, actionable message if it's missing. This is enforced
  end-to-end: `.env.example` ships with every variable name present but
  **blank**, `.env` is gitignored, and there is no code path that mocks a
  successful GitHub/AWS/OpenAI response when the real credential is absent.
- **Isolated validation sandbox**: AI-generated patches are never trusted
  blind — `aegis-validation` applies them in a resource-limited process
  (`SANDBOX_CPU_LIMIT_SECONDS`, `SANDBOX_MEMORY_LIMIT_MB`, `SANDBOX_TIMEOUT_MS`,
  `SANDBOX_MAX_PROCESSES`, `SANDBOX_NETWORK_DISABLED=true`) and only
  proceeds to `aegis-pr-creation` if the build, the test suite, *and* a
  re-run of the C++ engine all confirm the patch is safe and actually fixes
  the finding.
- **Rate limiting**: auth endpoints (`/register`, `/login`) are
  rate-limited per-IP (`backend/src/middleware/rateLimit.ts`).
- **Automated test coverage**: 60 backend Vitest tests (diff parsing,
  crypto/signature verification, typed error hierarchy, JWT token service,
  env-config validation, error-handler middleware, webhook signature
  verification) + 26 frontend Vitest/RTL tests (UI components, auth store) —
  all exercising real implementation code, zero mocked business logic. See
  CI job definitions in `.github/workflows/ci.yml`.

## 6. Deployment topology

Two supported deployment shapes, both running the *same* source tree:

1. **Sandbox / bare-metal dev** (`scripts/dev-recover.sh`,
   `ecosystem.config.cjs`): apt-installed Postgres 17 + pgvector + Redis on
   the host, PM2 manages 3 processes (`aegis-backend`, `aegis-ingestion-worker`,
   native `aegis-engine` binary), Vite dev server (or a static preview) for
   the frontend.
2. **Docker Compose** (`docker-compose.yml`): 7 services — `postgres`
   (`pgvector/pgvector:pg17` image), `redis`, `engine` (multi-stage C++
   build, hard-fails on any failing unit test — see `engine/Dockerfile`),
   `backend` + `worker` (same multi-stage Node image, different `command:`),
   `frontend` (nginx serving the Vite production build, reverse-proxying
   `/api/*` and `/socket.io/*` to `backend`), plus a one-shot `migrate`
   tooling profile (`docker compose --profile tools run --rm migrate`).

CI (`.github/workflows/ci.yml`) runs on every push/PR: backend
typecheck+migrate+build+test against real ephemeral Postgres/Redis service
containers, frontend test+build, engine cmake-build+ctest, and a
docker-build job that builds all three production images — no job
fabricates a passing result; each runs the project's actual tooling.

## 7. Frontend structure

`frontend/src/pages/`: `LoginPage`, `AuthCallbackPage` (GitHub OAuth
redirect target), `OverviewPage`, `RepositoriesPage` /
`RepositoryDetailPage`, `ScansPage` / `ScanDetailPage` (live status via
WebSocket), `FindingsPage` / `FindingDetailPage` (triggers AI remediation),
`SettingsPage`, `SystemPage` (health/integrations dashboard, mirrors `GET
/api/system/status`). Every page footer renders the required **"Made by
Manish"** credit (`frontend/src/components/layout/Footer.tsx`, unit-tested
in `Footer.test.tsx`).
