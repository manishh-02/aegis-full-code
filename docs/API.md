# AEGIS — REST + WebSocket API Reference

This document describes every HTTP route and the WebSocket event contract
exposed by the AEGIS backend (`backend/src/index.ts`), generated directly
from the current route implementations under `backend/src/routes/`. It is
kept in sync with the code — if a route changes, update this file in the
same commit.

- **Base URL (local dev / sandbox)**: `http://localhost:4000`
- **Base URL (docker-compose)**: `http://localhost:4000` (proxied through the
  frontend's nginx at `http://localhost:8080/api/*`)
- **Content type**: `application/json` for all request/response bodies
  unless noted otherwise.
- **Auth**: Bearer JWT access token in `Authorization: Bearer <token>`, plus
  an `httpOnly` refresh-token cookie (`aegis_refresh_token`) issued by
  `/api/auth/login` / `/api/auth/register` / the GitHub OAuth callback.

## Conventions

### Error response shape

Every error (validation, auth, not-found, integration-not-configured,
internal) is returned as JSON in this shape (see
`backend/src/middleware/errorHandler.ts`):

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable description",
    "details": { "...optional structured detail, e.g. Zod issues" }
  },
  "requestId": "uuid-per-request"
}
```

| HTTP status | `error.code`                     | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Malformed/invalid request body or params (Zod schema failure) |
| 401 | `AUTHENTICATION_ERROR` | Missing/invalid/expired JWT |
| 403 | `AUTHORIZATION_ERROR` | Authenticated, but does not own the resource / lacks the required role |
| 404 | `NOT_FOUND` | Resource does not exist |
| 409 | `CONFLICT` | State conflict (e.g. duplicate resource) |
| 429 | `RATE_LIMIT_EXCEEDED` | Too many requests to a rate-limited route |
| **503** | **`INTEGRATION_NOT_CONFIGURED`** | **A required external integration's credentials are not set. See below.** |
| 500 | `INTERNAL_SERVER_ERROR` | Unhandled server error |

### `IntegrationNotConfiguredError` (HTTP 503) — the "no fabricated success" contract

AEGIS **never fabricates a successful response for an external integration
it cannot actually reach.** Any route that depends on GitHub OAuth, the
GitHub App, GitHub webhooks, AWS S3, or OpenAI checks the relevant
`.env` variables (via `backend/src/config/env.ts`) *before* attempting the
call. If they are blank, the route throws `IntegrationNotConfiguredError`
instead of calling the provider:

```json
{
  "error": {
    "code": "INTEGRATION_NOT_CONFIGURED",
    "message": "OpenAI / GenAI remediation integration is not configured. Missing environment variable(s): OPENAI_API_KEY. Set them in .env (see .env.example) to enable this feature.",
    "details": { "integration": "OpenAI / GenAI remediation", "missingVars": ["OPENAI_API_KEY"] }
  },
  "requestId": "..."
}
```

Routes gated this way: `GET /api/auth/github`, `GET /api/auth/github/callback`
(needs `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`), `POST /api/webhooks/github`
(needs `GITHUB_WEBHOOK_SECRET`), `POST /api/findings/:id/remediate` (needs
`OPENAI_API_KEY`). AWS S3 failures degrade more gently — see `GET
/api/scans/:id/snapshot-url`.

### Roles (RBAC)

`UserRole = 'admin' | 'member' | 'viewer'` (see `backend/src/types/domain.ts`).
The JWT access token payload carries the caller's role; `requireRole(...)`
(`backend/src/middleware/auth.ts`) gates role-restricted actions (currently
enforced at the service layer for destructive operations — see
`docs/DECISIONS.md` for the ownership-scoping pattern used on every list/get
route below: a caller can only ever see repositories/scans/findings/patches/
PRs that belong to a repository **they own**, verified by loading the
resource's parent repository and comparing `repo.ownerId === req.user.id`).

---

## Auth — `/api/auth`

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/auth/register` | none (rate-limited: 10/min) | Create an account with email+password. Body: `{ email, password (min 8), name }`. Returns `201 { user, accessToken }`, sets `aegis_refresh_token` httpOnly cookie. |
| POST | `/api/auth/login` | none (rate-limited: 20/min) | Body: `{ email, password }`. Returns `200 { user, accessToken }` + refresh cookie. |
| POST | `/api/auth/refresh` | refresh cookie | Rotates the refresh token, returns a new `{ user, accessToken }`. 400 if no cookie present. |
| POST | `/api/auth/logout` | refresh cookie | Revokes the refresh token, clears the cookie. Returns `204`. |
| GET | `/api/auth/github` | none | Redirects to GitHub's OAuth authorize URL. **503** if `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` unset. |
| GET | `/api/auth/github/callback` | none (state-verified) | OAuth callback (`?code=&state=`). Verifies CSRF state cookie, exchanges code for tokens, creates/links the account, redirects to `${FRONTEND_BASE_URL}/auth/callback`. **503** if OAuth not configured; **400** on missing code / state mismatch. |

## Repositories — `/api/repositories` (all routes require auth)

| Method | Path | Description |
|---|---|---|
| GET | `/api/repositories` | List all repositories owned by the caller. |
| GET | `/api/repositories/:id` | Get one repository (404 if missing, 403 if not owned by caller). |
| POST | `/api/repositories/import` | Body: `{ githubRepoId: number, fullName: "owner/repo" }`. Verifies the repo exists among the caller's connected GitHub account's repos, persists it, and best-effort registers a GitHub webhook (silently continues with `webhookActive: false` if that fails or `GITHUB_WEBHOOK_SECRET` is unset). Returns existing record (`200`) if already imported, else `201`. |
| POST | `/api/repositories/:id/scans` | Resolves the repository's default branch HEAD commit SHA live via the GitHub API, creates a `Scan` row (`triggeredBy: 'manual'`), and enqueues an `aegis-ingestion` job. Returns `201` with the created scan. |

## Scans — `/api/scans` (all routes require auth)

| Method | Path | Description |
|---|---|---|
| GET | `/api/scans?repositoryId=<uuid>` | List scans. With `repositoryId`: ownership-checked, all scans for that repo. Without it: merged, most-recent-50 scans across every repository the caller owns. |
| GET | `/api/scans/:id` | Get one scan (ownership verified via its repository). |
| GET | `/api/scans/:id/snapshot-url` | Returns a short-lived S3 pre-signed download URL for the scan's archived source snapshot: `{ url, key, expiresInSeconds }`. **400** if the scan has no `s3SnapshotKey` (S3 wasn't configured at ingestion time, or upload fell back to local-only). |

## Findings — `/api/findings` (all routes require auth)

A "finding" is one security / complexity / architecture issue surfaced by
the C++ analysis engine's scanners (security_scanner.cpp,
complexity_scanner.cpp, dependency_graph.cpp, call_graph.cpp) and persisted
by the `aegis-analysis` worker.

| Method | Path | Description |
|---|---|---|
| GET | `/api/findings?repositoryId=&scanId=&severity=` | List findings, same ownership-scoping pattern as `/api/scans`. |
| GET | `/api/findings/:id` | Get one finding. |
| POST | `/api/findings/:id/remediate` | Kicks off the RAG+GenAI patch-generation agent for this finding: sets its status to `ai_investigating`, enqueues an `aegis-ai-remediation` job, publishes an `AI_STARTED` WebSocket event. Returns `202` with the updated finding. **503** if `OPENAI_API_KEY` is unset. |

## Patches — `/api/patches` (all routes require auth)

A "patch" is the diff generated by the AI remediation agent for one
finding, tracked through the isolated validation sandbox.

| Method | Path | Description |
|---|---|---|
| GET | `/api/patches/:id` | Returns the patch plus its full `validationRuns` history (build+test+re-analysis attempts). Ownership verified via patch → finding → repository chain. |
| POST | `/api/patches/:id/validate` | Explicitly (re-)triggers the isolated sandbox validation pipeline: sets the parent finding to `validating`, enqueues an `aegis-validation` job, publishes a `VALIDATION_STARTED` event. Returns `202` with the updated patch. |

## Pull Requests — `/api/pull-requests` (all routes require auth)

| Method | Path | Description |
|---|---|---|
| GET | `/api/pull-requests?repositoryId=<uuid>` | List PRs opened by the `aegis-pr-creation` worker, same ownership-scoping pattern as `/api/scans`. |

## GitHub — `/api/github` (all routes require auth)

| Method | Path | Description |
|---|---|---|
| GET | `/api/github/repos` | Lists the authenticated GitHub account's repositories (for the "import repository" picker). **400** if the caller hasn't completed `GET /api/auth/github` yet. |

## Webhooks — `/api/webhooks` (public, signature-verified — no JWT)

| Method | Path | Description |
|---|---|---|
| POST | `/api/webhooks/github` | GitHub push-event receiver — the autonomous trigger for the whole pipeline. Verifies `X-Hub-Signature-256` via HMAC-SHA256 over the raw request body (`crypto.timingSafeEqual`, no timing side-channel) using `GITHUB_WEBHOOK_SECRET`. **503** if that secret is unset (the endpoint refuses to process anything without real signature verification — never "trusts" an unauthenticated call). Handles `ping` (ack only), non-`push` events (ack, `processed:false`), branch/tag deletions (ack, `processed:false`), and unmatched repositories (ack, `processed:false`). For a real push to a tracked repository's default branch: creates a `Scan` (`triggeredBy: 'webhook'`), enqueues `aegis-ingestion`, publishes a `SCAN_STARTED` event. Returns `202 { received, event, processed, scans: [{scanId, repositoryId}] }`. |

## System — `/api/system` (optional auth)

| Method | Path | Description |
|---|---|---|
| GET | `/api/system/status` | Aggregated live health check — **every field reflects a real check, never a fabricated "up"**: `database`/`redis` are pinged live; `engine` performs a real gRPC HealthCheck RPC against the C++ engine; `s3` calls `checkS3Connectivity()`; `queues` are live BullMQ job counts for all 6 queues; `integrations` are booleans derived straight from which `.env` variables are actually set. See example response below. |

`GET /api/system/status` example response:

```json
{
  "api": "up",
  "database": "up",
  "redis": "up",
  "queues": {
    "aegis-ingestion": { "active": 0, "waiting": 0, "failed": 0, "completed": 3 },
    "aegis-analysis": { "active": 0, "waiting": 0, "failed": 0, "completed": 3 },
    "aegis-embedding": { "active": 0, "waiting": 0, "failed": 0, "completed": 3 },
    "aegis-ai-remediation": { "active": 0, "waiting": 0, "failed": 0, "completed": 1 },
    "aegis-validation": { "active": 0, "waiting": 0, "failed": 0, "completed": 1 },
    "aegis-pr-creation": { "active": 0, "waiting": 0, "failed": 0, "completed": 1 }
  },
  "engine": "up",
  "s3": "not_configured",
  "uptimeSeconds": 184,
  "integrations": {
    "githubApp": false,
    "githubOAuth": false,
    "githubWebhook": false,
    "awsS3": false,
    "openAi": false
  }
}
```

## Health

| Method | Path | Description |
|---|---|---|
| GET | `/health` | Bare liveness probe (used by the backend's own Docker `HEALTHCHECK`). Returns `{ "status": "ok", "service": "aegis" }`. No auth, no dependency checks — use `/api/system/status` for a real dependency-level health view. |

---

## WebSocket (Socket.IO) — live scan status

`backend/src/ws/server.ts` mounts Socket.IO at path `/socket.io` on the same
HTTP server/port as the REST API (`4000`).

### Connecting

```js
import { io } from 'socket.io-client';
const socket = io('http://localhost:4000', {
  path: '/socket.io',
  auth: { token: accessToken }, // same JWT access token as REST calls
});
```

A connection without a valid `token` (in `auth.token` or `?token=` query
param) is rejected with error `AUTHENTICATION_REQUIRED`.

### Rooms

- `global` — every pipeline event across every repository the caller can
  see (subject to future per-repo authorization hardening noted in
  `docs/PROGRESS.md`).
- `repo:<repositoryId>` — events scoped to one repository.

```js
socket.emit('subscribe', { room: 'repo:11111111-1111-1111-1111-111111111111' });
socket.emit('unsubscribe', { room: 'global' });
```

### Events pushed to the client

All pipeline stages publish structured events to Redis Pub/Sub
(`backend/src/ws/scanEventBus.ts`, channel `SCAN_EVENTS_CHANNEL`), which the
WebSocket server fans out to matching rooms as a single event name:

```js
socket.on('scan:event', (event) => {
  // event: { type, scanId, repositoryId, payload, timestamp }
});
```

Observed `event.type` values across the pipeline (see the six
`backend/src/workers/*.ts` files and the routes above for where each is
published): `SCAN_STARTED`, `INGESTION_COMPLETE`, `ANALYSIS_STARTED`,
`ANALYSIS_COMPLETE`, `EMBEDDING_COMPLETE`, `AI_STARTED`, `AI_PATCH_GENERATED`,
`VALIDATION_STARTED`, `VALIDATION_COMPLETE`, `VALIDATION_FAILED`,
`PR_CREATED`, `SCAN_FAILED`. This is the mechanism the frontend's scan
detail/overview pages use to show live status without polling.

---

## gRPC (internal — backend ↔ C++ engine only, not user-facing)

The backend never exposes the engine's gRPC service directly to the
frontend. `backend/src/grpc/engineClient.ts` is the sole caller, using
`@grpc/grpc-js` + `@grpc/proto-loader` against `engine/proto/analysis.proto`.
See `docs/ARCHITECTURE.md` for the full service definition and message
shapes.
