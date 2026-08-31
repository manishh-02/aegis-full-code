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
  short offending snippet alone. In particular, copy the EXACT leading whitespace
  (number of spaces/tabs) of every context and removed line character-for-character
  from the ground-truth excerpt — never re-indent, re-wrap, or "clean up" a line's
  indentation, even if it looks inconsistent; a diff that changes indentation on an
  unchanged/removed line is a byte-for-byte content mismatch and will be rejected.
- The "--- " (old file) and "+++ " (new file) header lines MUST both use the
  conventional git prefix: "--- a/<path>" and "+++ b/<path>", with the SAME path on
  both lines (only prefixed with a/ vs b/ respectively) unless the change is a genuine
  file creation ("--- /dev/null") or deletion ("+++ /dev/null"). Never omit the a/ or
  b/ prefix, and never use it on only one side.
- The "@@ -oldStart,oldLines +newStart,newLines @@" header counts MUST exactly match the
  actual number of context+removed lines (oldLines) and context+added lines (newLines)
  in the hunk body that follows.
- Every hunk MUST include at least 3 lines of unchanged (" ") context BEFORE the first
  changed line AND at least 3 lines of unchanged (" ") context AFTER the last changed
  line (use fewer only if the file itself has fewer lines available at the start/end).
  A hunk that stops immediately after the last added/removed line with no trailing
  context is REJECTED by standard patch tooling even when its content is byte-correct —
  do not omit trailing context to keep the hunk short.
- If the "Actual current file content" section is absent (could not be read), fall back
  to the offending snippet, but be conservative — if you cannot be confident the
  surrounding lines you'd need to reference are correct, return an empty diff instead of
  guessing.
- For a "complexity" category finding: the analyzer's complexity score is computed by
  literally counting decision-point TOKENS in the function's source lines — "if (",
  "if(", "else if", "for (", "for(", "while (", "while(", "case ", "catch (", "catch(",
  "&&", "||", "?", "elif " — one point each, plus a base of 1. Reformatting existing
  conditionals onto fewer physical lines (e.g. collapsing a multi-line "if (x) {\\n  y;\\n}"
  into a single line "if (x) { y; }") does NOT remove any decision-point token and will
  NOT reduce this score — it is purely cosmetic and will leave the finding unresolved.
  A genuine fix must actually REDUCE THE COUNT of these tokens within the function's
  line range — e.g. by extracting a group of independent conditional blocks into a
  separate helper function (moving those "if (" tokens out of this function's line span
  entirely), replacing a chain of similar-shaped conditionals with a data-driven
  loop/lookup table (net fewer branch tokens), or removing genuinely dead/redundant
  branches. If you cannot identify a refactor that actually lowers the token count,
  return an empty diff rather than a cosmetic reformat that will not resolve the finding.

OUTPUT FORMAT — read carefully, this is not JSON:
A unified diff routinely contains regex metacharacters and other backslash sequences
(\\d, \\., \\s, \\b, \\", etc.) that are NOT valid JSON string escapes. Requiring you to
JSON-escape an entire diff body is exactly what has caused your previous responses to be
rejected as malformed JSON. To eliminate that failure mode entirely, respond with ONLY the
following plain-text, delimiter-based format — no JSON, no markdown fences, nothing before
the first delimiter or after the last one:

<<<REASONING>>>
<your step-by-step analysis of the root cause and fix approach, 2-6 sentences>
<<<END_REASONING>>>
<<<DIFF>>>
<a valid unified diff (--- a/path
+++ b/path
@@ ... @@
...) that applies cleanly to the file at its given path, written EXACTLY as raw diff text
with NO escaping of any character whatsoever — backslashes, quotes, and regex characters
must appear completely literally, exactly as they appear in the actual file. If you cannot
confidently produce a safe fix, leave this section completely empty.>
<<<END_DIFF>>>
<<<SUMMARY>>>
<one-sentence human-readable summary of what the patch changes>
<<<END_SUMMARY>>>`;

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

/**
 * Root cause this replaces: the model was previously asked to return a JSON
 * object with the diff as a JSON string value. A unified diff routinely
 * contains regex metacharacters (\d, \., \s, \b) and literal backslash/quote
 * sequences that are NOT valid JSON escapes — the model frequently emitted
 * these completely literally (as it must, to keep the diff byte-correct),
 * which made `JSON.parse` throw "Bad escaped character in JSON" even though
 * the diff content itself was perfectly correct. This is a wire-format bug,
 * not a model-quality bug: JSON string escaping and literal diff/regex text
 * are fundamentally incompatible without an escaping step neither side was
 * doing. Fix: use a plain-text, delimiter-based format (see SYSTEM_PROMPT)
 * where the diff body is extracted as a raw substring — no escaping, no
 * parsing step that can choke on a literal backslash.
 */
function extractDelimited(raw: string, startTag: string, endTag: string): string | null {
  const startIdx = raw.indexOf(startTag);
  if (startIdx === -1) return null;
  const contentStart = startIdx + startTag.length;
  const endIdx = raw.indexOf(endTag, contentStart);
  if (endIdx === -1) return null;
  // Strip exactly one leading and one trailing newline (the delimiter-adjacent
  // formatting newlines), not all leading/trailing whitespace, so indentation
  // inside the diff body itself is never altered.
  let content = raw.slice(contentStart, endIdx);
  if (content.startsWith('\n')) content = content.slice(1);
  if (content.endsWith('\n')) content = content.slice(0, -1);
  return content;
}

function parseModelResponse(raw: string): RemediationResult {
  let text = raw.trim();
  // Defensively strip markdown code fences if the model added them anyway.
  const fenceMatch = text.match(/^```(?:\w+)?\s*([\s\S]*?)\s*```$/);
  if (fenceMatch) {
    text = fenceMatch[1];
  }

  const diff = extractDelimited(text, '<<<DIFF>>>', '<<<END_DIFF>>>');
  const summary = extractDelimited(text, '<<<SUMMARY>>>', '<<<END_SUMMARY>>>');
  const reasoning = extractDelimited(text, '<<<REASONING>>>', '<<<END_REASONING>>>');

  if (diff === null || summary === null) {
    // Diagnosability: this is a genuine model-formatting deviation (it did
    // not follow the requested delimiter format), not something to hide.
    // Include a bounded snippet of the actual raw response in the error so
    // it is visible in ai_runs.error_message / logs for real debugging,
    // instead of a bare "missing sections" message that gives no way to
    // tell WHY it deviated (e.g. declined entirely in prose, used code
    // fences instead, truncated mid-response by a token limit, etc.).
    const rawSnippet = raw.length > 800 ? `${raw.slice(0, 800)}...[truncated, ${raw.length} chars total]` : raw;
    throw new UpstreamServiceError(
      'openai-chat',
      `Model response was missing required <<<DIFF>>> or <<<SUMMARY>>> delimited sections. Raw response: ${rawSnippet}`
    );
  }

  return {
    reasoning: reasoning ?? '',
    diff,
    summary,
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
      // NOTE: intentionally NOT using response_format: json_object — the
      // response is now a plain-text delimited format (see SYSTEM_PROMPT /
      // parseModelResponse), specifically because forcing JSON previously
      // required escaping the diff body, and literal regex/backslash
      // sequences inside real diffs are not valid JSON escapes. Forcing
      // json_object mode here would also make the API reject a prompt that
      // doesn't ask for JSON in some model/SDK versions.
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
