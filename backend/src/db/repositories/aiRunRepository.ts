import { query } from '../pool.js';

/**
 * Repository helper for `ai_runs` + `ai_tool_calls` — the GenAI remediation
 * agent's investigation trace. Every remediation attempt gets exactly one
 * `ai_runs` row (status running -> completed|failed) and zero-or-more
 * `ai_tool_calls` rows recording each discrete step the agent took (RAG
 * retrieval, patch generation, etc.) with real input/output/duration, so the
 * investigation is auditable rather than a black box.
 */

export interface AiRun {
  id: string;
  findingId: string;
  status: 'running' | 'completed' | 'failed';
  model: string | null;
  reasoning: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

interface AiRunRow {
  id: string;
  finding_id: string;
  status: AiRun['status'];
  model: string | null;
  reasoning: string | null;
  error_message: string | null;
  started_at: Date;
  finished_at: Date | null;
}

function mapAiRun(row: AiRunRow): AiRun {
  return {
    id: row.id,
    findingId: row.finding_id,
    status: row.status,
    model: row.model,
    reasoning: row.reasoning,
    errorMessage: row.error_message,
    startedAt: row.started_at.toISOString(),
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}

export async function createAiRun(params: {
  findingId: string;
  model: string | null;
}): Promise<AiRun> {
  const result = await query<AiRunRow>(
    `INSERT INTO ai_runs (finding_id, status, model)
     VALUES ($1, 'running', $2)
     RETURNING *`,
    [params.findingId, params.model]
  );
  return mapAiRun(result.rows[0]);
}

export async function findAiRunById(id: string): Promise<AiRun | null> {
  const result = await query<AiRunRow>('SELECT * FROM ai_runs WHERE id = $1', [id]);
  return result.rows[0] ? mapAiRun(result.rows[0]) : null;
}

export async function completeAiRun(id: string, reasoning: string | null): Promise<void> {
  await query(
    `UPDATE ai_runs SET status = 'completed', reasoning = $2, finished_at = now() WHERE id = $1`,
    [id, reasoning]
  );
}

export async function failAiRun(id: string, errorMessage: string): Promise<void> {
  await query(
    `UPDATE ai_runs SET status = 'failed', error_message = $2, finished_at = now() WHERE id = $1`,
    [id, errorMessage]
  );
}

export async function recordAiToolCall(params: {
  aiRunId: string;
  toolName: string;
  input: unknown;
  output?: unknown;
  error?: string | null;
  durationMs?: number | null;
}): Promise<void> {
  await query(
    `INSERT INTO ai_tool_calls (ai_run_id, tool_name, input, output, error, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      params.aiRunId,
      params.toolName,
      JSON.stringify(params.input ?? null),
      params.output !== undefined ? JSON.stringify(params.output) : null,
      params.error ?? null,
      params.durationMs ?? null,
    ]
  );
}
