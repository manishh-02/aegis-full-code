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

/**
 * Embeds a single batch of text strings in one API call (OpenAI's
 * embeddings endpoint natively supports batched input). Returns vectors in
 * the same order as the input array.
 */
export async function embedBatch(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];

  const openai = getClient();
  const inputs = texts.map((t) => t.slice(0, MAX_INPUT_CHARS));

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
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err }, 'OpenAI embeddings API call failed');
    throw new UpstreamServiceError('openai-embeddings', message);
  }
}

/** Formats a numeric embedding vector as a pgvector literal, e.g. '[0.1,0.2,...]'. */
export function toPgVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}
