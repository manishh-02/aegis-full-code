import OpenAI from 'openai';

import { config, isOpenAiConfigured } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { IntegrationNotConfiguredError, UpstreamServiceError } from '../utils/errors.js';

/**
 * Thin wrapper around the OpenAI embeddings API for the RAG / repository-
 * intelligence pipeline. Follows the same "fail loud, never fabricate" rule
 * as every other external integration in this project: if `OPENAI_API_KEY`
 * is not configured, every call here throws `IntegrationNotConfiguredError`
 * (HTTP 503 once it bubbles up through a route, or a clean job failure once
 * it bubbles up through the embedding worker) — it never returns a fake/zero
 * vector and never silently no-ops.
 */

let client: OpenAI | null = null;

function getClient(): OpenAI {
  if (!isOpenAiConfigured()) {
    throw new IntegrationNotConfiguredError('OpenAI / embeddings', ['OPENAI_API_KEY']);
  }
  if (!client) {
    client = new OpenAI({ apiKey: config.OPENAI_API_KEY, baseURL: config.OPENAI_BASE_URL });
  }
  return client;
}

// text-embedding-3-small's max input is 8191 tokens; the caller
// (codeChunker.ts) already caps chunk content well under that in
// characters, but this is a final defensive truncation in case a single
// very dense line (e.g. a minified JSON blob) inflates token count without
// inflating character count much.
const MAX_INPUT_CHARS = 24_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extracts how long to wait before retrying a 429 response, preferring the
 * most precise source available:
 *  1. Google's Gemini API (reached via the OpenAI-compatible endpoint)
 *     returns a JSON error body with a `google.rpc.RetryInfo` detail whose
 *     `retryDelay` field (e.g. "41s") is the exact time until its per-minute
 *     quota window resets — using this avoids both under- and over-waiting.
 *  2. A standard RFC 9110 `Retry-After` HTTP response header, if present
 *     (used by OpenAI itself and some other providers).
 * Returns null when neither is present/parsable, so the caller falls back
 * to exponential backoff.
 */
function getRetryAfterMs(err: unknown): number | null {
  // (1) Gemini-style JSON body: err.error.details[].retryDelay ("41s" / "1.5s")
  const errorBody = (err as { error?: { details?: unknown[] } } | undefined)?.error;
  const details = errorBody?.details;
  if (Array.isArray(details)) {
    for (const detail of details) {
      const retryDelay = (detail as { retryDelay?: unknown } | undefined)?.retryDelay;
      if (typeof retryDelay === 'string') {
        const match = retryDelay.match(/^([\d.]+)s$/);
        if (match) {
          const seconds = Number(match[1]);
          if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
        }
      }
    }
  }

  // (2) Standard HTTP Retry-After header.
  const headers = (err as { headers?: unknown } | undefined)?.headers;
  if (headers) {
    const raw =
      typeof (headers as { get?: (k: string) => string | null }).get === 'function'
        ? (headers as { get: (k: string) => string | null }).get('retry-after')
        : (headers as Record<string, string>)['retry-after'];
    if (raw) {
      const seconds = Number(raw);
      if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    }
  }

  return null;
}

function isRateLimitError(err: unknown): boolean {
  const status = (err as { status?: number } | undefined)?.status;
  return status === 429;
}

/**
 * Embeds a single batch of text strings in one API call (OpenAI's
 * embeddings endpoint natively supports batched input). Returns vectors in
 * the same order as the input array.
 *
 * Rate-limit resilience: Gemini's free tier (accessed via the OpenAI-
 * compatible endpoint) enforces a strict per-minute request ceiling that is
 * easy to hit when embedding an entire repository. On an HTTP 429 this
 * retries the SAME batch in place — honoring the `Retry-After` response
 * header when the provider sends one, otherwise using exponential backoff
 * (1s, 2s, 4s, ...) — up to `config.EMBEDDING_MAX_RETRIES` times before
 * giving up and letting the error propagate to BullMQ's own job-level retry.
 */
export async function embedBatch(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];

  const openai = getClient();
  const inputs = texts.map((t) => t.slice(0, MAX_INPUT_CHARS));

  let lastErr: unknown;
  const maxAttempts = config.EMBEDDING_MAX_RETRIES + 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await openai.embeddings.create({
        model: config.OPENAI_EMBEDDING_MODEL,
        input: inputs,
        // Pinned to 1536 to match the `code_chunks.embedding vector(1536)`
        // column (see migrations/0001_initial_schema.up.sql). Google's
        // Gemini embedding models default to a much larger native dimension
        // (3072 for gemini-embedding-2) but support truncating the output via
        // this OpenAI-compatible `dimensions` parameter; OpenAI's own
        // text-embedding-3-small/large models support the same parameter, so
        // this line works unmodified against either provider.
        dimensions: 1536,
      });
      // OpenAI guarantees response.data is returned in the same order as the
      // input array, indexed by response.data[i].index.
      const sorted = [...response.data].sort((a, b) => a.index - b.index);
      return sorted.map((d) => d.embedding);
    } catch (err) {
      lastErr = err;
      const isLastAttempt = attempt === maxAttempts;
      if (!isRateLimitError(err) || isLastAttempt) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error({ err, attempt, maxAttempts }, 'OpenAI embeddings API call failed');
        throw new UpstreamServiceError('openai-embeddings', message);
      }
      const retryAfterMs = getRetryAfterMs(err);
      const backoffMs = retryAfterMs ?? Math.min(2 ** (attempt - 1) * 1000, 30_000);
      logger.warn(
        { attempt, maxAttempts, backoffMs, batchSize: inputs.length },
        'OpenAI embeddings API rate-limited (429) — retrying batch after backoff'
      );
      await sleep(backoffMs);
    }
  }
  // Unreachable (loop always returns or throws), but keeps TypeScript happy.
  const message = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new UpstreamServiceError('openai-embeddings', message);
}

/** Formats a numeric embedding vector as a pgvector literal, e.g. '[0.1,0.2,...]'. */
export function toPgVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}
