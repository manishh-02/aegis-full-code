import { query } from '../pool.js';
import type { Patch } from '../../types/domain.js';

/**
 * Repository helper for the `patches` table — a generated remediation diff
 * for a single finding, produced by the GenAI agent and later consumed by
 * the (not-yet-written) validation-sandbox and PR-creation workers.
 */

interface PatchRow {
  id: string;
  finding_id: string;
  ai_run_id: string | null;
  diff: string;
  summary: string;
  status: Patch['status'];
  branch_name: string | null;
  created_at: Date;
}

function mapPatch(row: PatchRow): Patch {
  return {
    id: row.id,
    findingId: row.finding_id,
    aiRunId: row.ai_run_id,
    diff: row.diff,
    summary: row.summary,
    status: row.status,
    branchName: row.branch_name,
    createdAt: row.created_at.toISOString(),
  };
}

export async function createPatch(params: {
  findingId: string;
  aiRunId: string | null;
  diff: string;
  summary: string;
}): Promise<Patch> {
  const result = await query<PatchRow>(
    `INSERT INTO patches (finding_id, ai_run_id, diff, summary, status)
     VALUES ($1, $2, $3, $4, 'pending')
     RETURNING *`,
    [params.findingId, params.aiRunId, params.diff, params.summary]
  );
  return mapPatch(result.rows[0]);
}

export async function findPatchById(id: string): Promise<Patch | null> {
  const result = await query<PatchRow>('SELECT * FROM patches WHERE id = $1', [id]);
  return result.rows[0] ? mapPatch(result.rows[0]) : null;
}

export async function findLatestPatchForFinding(findingId: string): Promise<Patch | null> {
  const result = await query<PatchRow>(
    'SELECT * FROM patches WHERE finding_id = $1 ORDER BY created_at DESC LIMIT 1',
    [findingId]
  );
  return result.rows[0] ? mapPatch(result.rows[0]) : null;
}

export async function updatePatchStatus(id: string, status: Patch['status']): Promise<void> {
  await query('UPDATE patches SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
}
