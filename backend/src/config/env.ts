import { config as loadDotenv, parse as parseDotenv } from 'dotenv';
import fs from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { z } from 'zod';

// Load environment variables from the monorepo root `.env` (one level above
// backend/), regardless of the process's current working directory. This
// keeps a single source of truth for env vars shared conceptually across
// backend/engine/frontend, matching the documented project layout.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_ENV_PATH = path.join(__dirname, '..', '..', '..', '.env');
const BACKEND_ENV_PATH = path.join(process.cwd(), '.env');
loadDotenv({ path: ROOT_ENV_PATH });
// Also attempt a backend-local .env (if present) without overriding values
// already loaded from the root file — supports running backend standalone.
loadDotenv();

/**
 * Read and parse a `.env` file's raw declared key/value pairs directly,
 * WITHOUT touching `process.env`. Returns `{}` if the file doesn't exist.
 *
 * Why this exists: `dotenv.config()` (used above) never overrides a key that
 * is already present in `process.env` when the process starts. Sandboxes,
 * CI runners, and developer shells frequently export unrelated variables
 * that happen to share a name with an Aegis *optional integration* variable
 * (the most concrete example hit during development: this very sandbox's
 * own shell exports `OPENAI_API_KEY` for the AI agent's own tool-use, which
 * is completely unrelated to this project). If we trusted `process.env`
 * alone for those optional vars, such ambient values would leak in and make
 * `isOpenAiConfigured()` / `getIntegrationStatus()` report an integration as
 * "configured" even though the project's own `.env` correctly has it blank
 * — a direct violation of the "no fabricated credentials, fail gracefully"
 * requirement. Parsing the file's literal contents lets us give explicit
 * `.env` declarations strict precedence over ambient environment pollution
 * for exactly these fields (see `loadConfig` below).
 */
function readEnvFile(filePath: string): Record<string, string> {
  try {
    if (fs.existsSync(filePath)) {
      return parseDotenv(fs.readFileSync(filePath, 'utf8'));
    }
  } catch {
    // Ignore unreadable/malformed file — fall through to process.env-based behavior.
  }
  return {};
}

/**
 * Centralized environment configuration.
 *
 * Design principle (per project requirements): CORE infrastructure variables
 * (DB, Redis, JWT secret, server port) are REQUIRED — the process refuses to
 * start with a clear, actionable error if they are missing. INTEGRATION
 * variables (GitHub App, AWS, OpenAI) are OPTIONAL at boot time: the app
 * starts fine without them, but any route/service that needs a missing
 * integration returns a structured 503 "integration not configured" error
 * instead of crashing, hanging, or fabricating a response.
 *
 * This file must never contain a literal secret. All values come from
 * process.env, sourced from `.env` (gitignored) — see `.env.example` for the
 * full list of variables and `docs/API.md` / `README.md` for which ones are
 * required for which features.
 */

const coreSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_NAME: z.string().default('aegis'),
  LOG_LEVEL: z.string().default('info'),

  BACKEND_PORT: z.coerce.number().int().positive().default(4000),
  BACKEND_HOST: z.string().default('0.0.0.0'),
  // The background worker process (src/worker.ts) never serves the main API,
  // but it DOES expose a minimal, real (non-fabricated) HTTP health endpoint
  // on this separate port so container/orchestrator health probes (Docker
  // HEALTHCHECK, docker-compose, k8s liveness/readiness) have something
  // genuine to check — see docs/DECISIONS.md ADR on worker healthchecks.
  WORKER_HEALTH_PORT: z.coerce.number().int().positive().default(4001),
  CORS_ORIGIN: z.string().default('http://localhost:8080'),
  PUBLIC_BASE_URL: z.string().default('http://localhost:4000'),
  FRONTEND_BASE_URL: z.string().default('http://localhost:8080'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required — set it in .env (see .env.example)'),
  DATABASE_SSL: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),

  REDIS_URL: z.string().min(1, 'REDIS_URL is required — set it in .env (see .env.example)'),

  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET is required and must be at least 16 characters — set it in .env'),
  JWT_ACCESS_TOKEN_TTL: z.coerce.number().int().positive().default(900),
  JWT_REFRESH_TOKEN_TTL: z.coerce.number().int().positive().default(1_209_600),
  SESSION_COOKIE_NAME: z.string().default('aegis_session'),
  PASSWORD_SALT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),

  SANDBOX_WORKDIR: z.string().default('/tmp/aegis-sandbox'),
  // How long a finished scan's extracted repo snapshot
  // (SANDBOX_WORKDIR/scans/<scanId>/repo) is kept on disk before the sweep
  // in sandboxCleanupService.ts deletes it. Snapshots for scans that are
  // still pending/running are NEVER deleted regardless of age — only scans
  // in a terminal state (completed/failed/cancelled) are eligible. Default
  // is generous enough to allow a developer to manually re-open a recent
  // scan's validation/patch details without the snapshot having vanished,
  // while still preventing unbounded disk growth over days/weeks of use.
  SANDBOX_SNAPSHOT_RETENTION_HOURS: z.coerce.number().int().positive().default(24),
  SANDBOX_CLEANUP_INTERVAL_MS: z.coerce.number().int().positive().default(30 * 60_000),
  SANDBOX_CPU_LIMIT_SECONDS: z.coerce.number().int().positive().default(60),
  SANDBOX_MEMORY_LIMIT_MB: z.coerce.number().int().positive().default(512),
  SANDBOX_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  SANDBOX_MAX_PROCESSES: z.coerce.number().int().positive().default(32),
  SANDBOX_NETWORK_DISABLED: z
    .string()
    .default('true')
    .transform((v) => v !== 'false'),

  QUEUE_CONCURRENCY_INGESTION: z.coerce.number().int().positive().default(2),
  QUEUE_CONCURRENCY_ANALYSIS: z.coerce.number().int().positive().default(2),
  QUEUE_CONCURRENCY_EMBEDDING: z.coerce.number().int().positive().default(2),
  QUEUE_CONCURRENCY_AI: z.coerce.number().int().positive().default(1),
  QUEUE_CONCURRENCY_VALIDATION: z.coerce.number().int().positive().default(1),
  QUEUE_CONCURRENCY_PR: z.coerce.number().int().positive().default(1),

  ENGINE_GRPC_HOST: z.string().default('localhost'),
  ENGINE_GRPC_PORT: z.coerce.number().int().positive().default(50051),
  ENGINE_GRPC_MAX_MESSAGE_MB: z.coerce.number().int().positive().default(64),
  ENGINE_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),

  OTEL_ENABLED: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional().default(''),
  OTEL_SERVICE_NAME: z.string().default('aegis-backend'),
});

// Optional integration variables — validated for *shape* only when present;
// absence is not a startup error. Each integration service checks these at
// point-of-use via the `isXConfigured()` helpers below.
const optionalSchema = z.object({
  GITHUB_APP_ID: z.string().optional().default(''),
  GITHUB_APP_SLUG: z.string().optional().default(''),
  GITHUB_PRIVATE_KEY: z.string().optional().default(''),
  GITHUB_PRIVATE_KEY_PATH: z.string().optional().default(''),
  GITHUB_CLIENT_ID: z.string().optional().default(''),
  GITHUB_CLIENT_SECRET: z.string().optional().default(''),
  GITHUB_WEBHOOK_SECRET: z.string().optional().default(''),
  GITHUB_OAUTH_CALLBACK_URL: z.string().optional().default(''),
  GITHUB_APP_INSTALL_URL: z.string().optional().default(''),

  AWS_REGION: z.string().optional().default(''),
  AWS_ACCESS_KEY_ID: z.string().optional().default(''),
  AWS_SECRET_ACCESS_KEY: z.string().optional().default(''),
  AWS_S3_BUCKET: z.string().optional().default(''),
  AWS_S3_ENDPOINT: z.string().optional().default(''),
  AWS_S3_FORCE_PATH_STYLE: z
    .string()
    .optional()
    .default('false')
    .transform((v) => v === 'true'),
  AWS_PRESIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().optional().default(900),

  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_BASE_URL: z.string().optional().default('https://api.openai.com/v1'),
  OPENAI_CHAT_MODEL: z.string().optional().default('gpt-4o-mini'),
  OPENAI_EMBEDDING_MODEL: z.string().optional().default('text-embedding-3-small'),
  AI_MAX_TOOL_CALLS_PER_RUN: z.coerce.number().int().positive().optional().default(12),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().optional().default(60_000),

  // How many code chunks are sent to the embeddings API per HTTP request.
  // OpenAI's own embeddings endpoint comfortably handles large batches, but
  // free-tier Gemini (accessed through the OpenAI-compatible endpoint) has a
  // much stricter per-minute request/token ceiling. A smaller batch size
  // means MORE requests for the same repository, but each request is
  // lighter — tune this down when running against a rate-limited provider.
  EMBEDDING_BATCH_SIZE: z.coerce.number().int().positive().optional().default(64),
  // Fixed pause inserted BETWEEN successive embedding batch requests (not
  // before the first one) to stay under a provider's requests-per-minute
  // ceiling. 0 (the default) preserves the original no-delay behavior for
  // providers without strict per-minute limits.
  EMBEDDING_BATCH_DELAY_MS: z.coerce.number().int().nonnegative().optional().default(0),
  // Maximum number of in-place retries `embedBatch()` performs for a single
  // batch when the provider responds with HTTP 429 (rate limited), honoring
  // the response's `Retry-After` header when present and falling back to
  // exponential backoff otherwise. This is independent of — and tried
  // BEFORE — BullMQ's own job-level retry (see `defaultJobOptions` in
  // `queues/definitions.ts`), so a transient per-minute quota bump is
  // absorbed within a single job attempt instead of failing the whole scan.
  EMBEDDING_MAX_RETRIES: z.coerce.number().int().nonnegative().optional().default(3),
});

const fullSchema = coreSchema.merge(optionalSchema);

export type AegisConfig = z.infer<typeof fullSchema>;

function buildEffectiveEnv(): Record<string, string | undefined> {
  // Start from the real process environment (covers Docker/CI/PM2-inherited
  // vars for deployments that don't ship a `.env` file at all).
  const effective: Record<string, string | undefined> = { ...process.env };

  // Then let anything explicitly declared in the project's own `.env` files
  // take strict precedence — this is what actually protects against ambient
  // shell pollution (see `readEnvFile` doc comment above). Root `.env` first,
  // backend-local `.env` second, matching the `loadDotenv` call order above.
  const fileDeclaredVars = {
    ...readEnvFile(ROOT_ENV_PATH),
    ...readEnvFile(BACKEND_ENV_PATH),
  };
  for (const [key, value] of Object.entries(fileDeclaredVars)) {
    effective[key] = value;
  }
  return effective;
}

function loadConfig(): AegisConfig {
  const parsed = fullSchema.safeParse(buildEffectiveEnv());
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    // eslint-disable-next-line no-console
    console.error(
      `\n[AEGIS CONFIG ERROR] Missing or invalid required environment variables:\n${issues}\n\n` +
        `Copy .env.example to .env and fill in the required values, then restart.\n`
    );
    process.exit(1);
  }
  return parsed.data;
}

export const config = loadConfig();

// ---- Integration availability helpers ----
// These NEVER throw; they return a boolean so calling code can respond with a
// clean 503 "integration not configured" instead of crashing or faking data.

export function isGithubAppConfigured(): boolean {
  return Boolean(
    config.GITHUB_APP_ID && (config.GITHUB_PRIVATE_KEY || config.GITHUB_PRIVATE_KEY_PATH)
  );
}

export function isGithubOAuthConfigured(): boolean {
  return Boolean(config.GITHUB_CLIENT_ID && config.GITHUB_CLIENT_SECRET);
}

export function isGithubWebhookConfigured(): boolean {
  return Boolean(config.GITHUB_WEBHOOK_SECRET);
}

export function isAwsS3Configured(): boolean {
  return Boolean(
    config.AWS_REGION &&
      config.AWS_ACCESS_KEY_ID &&
      config.AWS_SECRET_ACCESS_KEY &&
      config.AWS_S3_BUCKET
  );
}

export function isOpenAiConfigured(): boolean {
  return Boolean(config.OPENAI_API_KEY);
}

export interface IntegrationStatus {
  githubApp: boolean;
  githubOAuth: boolean;
  githubWebhook: boolean;
  awsS3: boolean;
  openAi: boolean;
}

export function getIntegrationStatus(): IntegrationStatus {
  return {
    githubApp: isGithubAppConfigured(),
    githubOAuth: isGithubOAuthConfigured(),
    githubWebhook: isGithubWebhookConfigured(),
    awsS3: isAwsS3Configured(),
    openAi: isOpenAiConfigured(),
  };
}
