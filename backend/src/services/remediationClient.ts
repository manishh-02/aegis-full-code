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
  /**
   * Verbatim, line-numbered excerpt of the ACTUAL current file content
   * (read directly from the scan's on-disk snapshot, not the analyzer's
   * one-line `snippet` and not semantically-similar RAG chunks), centered
   * on `startLine`-`endLine`. This is the authoritative ground truth for
   * constructing a unified-diff hunk's context lines. Root cause this
   * field addresses: without it, the model has never seen more than a
   * single offending line and must guess/hallucinate the surrounding
   * lines when writing "@@ -a,b +c,d @@" hunk headers and " " context
   * lines — the confirmed source of both hunk-header-count mismatches
   * ("corrupt patch") and outright content mismatches ("patch does not
   * apply") observed in real end-to-end runs. Null if the file could not
   * be read from the snapshot (falls back to the old snippet-only
   * behavior rather than failing the whole remediation attempt).
   */
  fileContext: string | null;
}

export interface RemediationResult {
  reasoning: string;
  diff: string;
  summary: string;
}

const SYSTEM_PROMPT = `You are Aegis, an autonomous AI software-engineering remediation agent.
You are given a single static-analysis finding (security, complexity, architecture, or
quality), a VERBATIM line-numbered excerpt of the actual current file content around the
finding (the "Actual current file content" section below, when present), and retrieved
context chunks from the same repository (via RAG/pgvector similarity search). Produce a
minimal, correct, unified-diff patch that fixes the underlying issue without changing
unrelated code.

CRITICAL RULES for constructing the diff:
- The "Actual current file content" section, when present, is ground truth: it is the
  EXACT, byte-for-byte current content of that region of the file, with line numbers
  prefixed as "LINE_NUMBER: content" for your reference only (do NOT include the
  "LINE_NUMBER: " prefix itself in the diff body).
- Every unchanged (" ") and removed ("-") line in your diff hunks MUST be copied
  VERBATIM (exact whitespace, quotes, brackets, regex characters, etc.) from that
  section — never paraphrase, reformat, or reconstruct a line from memory or from the
  short offending snippet alone.
- The "@@ -oldStart,oldLines +newStart,newLines @@" header counts MUST exactly match the
  actual number of context+removed lines (oldLines) and context+added lines (newLines)
  in the hunk body that follows.
- If the "Actual current file content" section is absent (could not be read), fall back
  to the offending snippet, but be conservative — if you cannot be confident the
  surrounding lines you'd need to reference are correct, return an empty diff instead of
  guessing.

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

  const fileContextSection = ctx.fileContext
    ? `Actual current file content (verbatim, line-numbered, ground truth — copy lines from here exactly into your diff, do not include the "N: " prefix in the diff body):
${ctx.fileContext}`
    : '(actual file content could not be read from the snapshot — fall back to the offending snippet below, and be conservative)';

  return `Finding: ${ctx.findingTitle}
Rule: ${ctx.ruleId}  Category: ${ctx.category}  Severity: ${ctx.severity}${ctx.cwe ? `  CWE: ${ctx.cwe}` : ''}
File: ${ctx.filePath} (lines ${ctx.startLine}-${ctx.endLine})

Description:
${ctx.findingDescription}

Offending snippet (single-line, analyzer-captured; may lack surrounding context):
${ctx.snippet ?? '(no snippet captured)'}

${fileContextSection}

Repository context retrieved via RAG (semantically related code, NOT necessarily
verbatim-adjacent to the finding — use only for understanding, never copy diff context
lines from this section):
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
