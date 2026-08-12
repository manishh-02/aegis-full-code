import OpenAI from 'openai';
import { config, isOpenAiConfigured } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { IntegrationNotConfiguredError, UpstreamServiceError } from '../utils/errors.js';

/**
 * Thin OpenAI chat-completion wrapper for the GenAI remediation agent.
 * Mirrors embeddingClient.ts's lazy-singleton + IntegrationNotConfiguredError
 * gating pattern exactly — never fabricates a patch or fakes a successful
 * response if OPENAI_API_KEY is unset.
 */

let client: OpenAI | null = null;

function getClient(): OpenAI {
  if (!isOpenAiConfigured()) {
    throw new IntegrationNotConfiguredError('OpenAI / GenAI remediation', ['OPENAI_API_KEY']);
  }
  if (!client) {
    client = new OpenAI({ apiKey: config.OPENAI_API_KEY, baseURL: config.OPENAI_BASE_URL });
  }
  return client;
}

export interface RemediationContext {
  findingTitle: string;
  findingDescription: string;
  ruleId: string;
  category: string;
  severity: string;
  cwe: string | null;
  filePath: string;
  startLine: number;
  endLine: number;
  snippet: string | null;
  relatedChunks: Array<{ filePath: string; symbolName: string | null; content: string }>;
}

export interface RemediationResult {
  reasoning: string;
  diff: string;
  summary: string;
}

const SYSTEM_PROMPT = `You are Aegis, an autonomous AI software-engineering remediation agent.
You are given a single static-analysis finding (security, complexity, architecture, or
quality) plus retrieved context chunks from the same repository (via RAG/pgvector
similarity search). Produce a minimal, correct, unified-diff patch that fixes the
underlying issue without changing unrelated code.

Respond with ONLY a JSON object (no markdown fences, no prose outside the JSON) matching
this exact shape:
{
  "reasoning": "<your step-by-step analysis of the root cause and fix approach, 2-6 sentences>",
  "diff": "<a valid unified diff (--- a/path\\n+++ b/path\\n@@ ... @@\\n...) that applies cleanly to the file at its given path; if you cannot confidently produce a safe fix, return an empty string here>",
  "summary": "<one-sentence human-readable summary of what the patch changes>"
}`;

function buildUserPrompt(ctx: RemediationContext): string {
  const relatedSection = ctx.relatedChunks.length
    ? ctx.relatedChunks
        .map(
          (c, i) =>
            `--- Related chunk ${i + 1}: ${c.filePath}${c.symbolName ? ` (${c.symbolName})` : ''} ---\n${c.content}`
        )
        .join('\n\n')
    : '(no related chunks retrieved)';

  return `Finding: ${ctx.findingTitle}
Rule: ${ctx.ruleId}  Category: ${ctx.category}  Severity: ${ctx.severity}${ctx.cwe ? `  CWE: ${ctx.cwe}` : ''}
File: ${ctx.filePath} (lines ${ctx.startLine}-${ctx.endLine})

Description:
${ctx.findingDescription}

Offending snippet:
${ctx.snippet ?? '(no snippet captured)'}

Repository context retrieved via RAG (semantically related code):
${relatedSection}

Produce the JSON response now.`;
}

function parseModelResponse(raw: string): RemediationResult {
  let jsonText = raw.trim();
  // Defensively strip markdown code fences if the model added them anyway.
  const fenceMatch = jsonText.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fenceMatch) {
    jsonText = fenceMatch[1];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new UpstreamServiceError(
      'openai-chat',
      `Model response was not valid JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as Record<string, unknown>).diff !== 'string' ||
    typeof (parsed as Record<string, unknown>).summary !== 'string'
  ) {
    throw new UpstreamServiceError(
      'openai-chat',
      'Model response JSON was missing required fields (diff, summary)'
    );
  }
  const obj = parsed as Record<string, unknown>;
  return {
    reasoning: typeof obj.reasoning === 'string' ? obj.reasoning : '',
    diff: obj.diff as string,
    summary: obj.summary as string,
  };
}

export async function generateRemediation(ctx: RemediationContext): Promise<RemediationResult> {
  const openai = getClient();
  try {
    const response = await openai.chat.completions.create({
      model: config.OPENAI_CHAT_MODEL,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(ctx) },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.2,
    });
    const content = response.choices[0]?.message?.content;
    if (!content) {
      throw new UpstreamServiceError('openai-chat', 'Model returned an empty response');
    }
    return parseModelResponse(content);
  } catch (err) {
    if (err instanceof UpstreamServiceError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err }, 'OpenAI chat-completion call failed');
    throw new UpstreamServiceError('openai-chat', message);
  }
}
