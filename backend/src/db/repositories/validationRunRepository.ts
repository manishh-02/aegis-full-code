import { query } from '../pool.js';

/**
 * Repository helper for the `validation_runs` table — one row per attempt to
 * validate a generated `patches` diff inside the isolated sandbox: apply the
 * diff to a fresh checkout, run the real project build + test commands, and
 * re-run the C++ analysis engine to confirm the original finding is actually
 * resolved with no new regressions introduced.
 */

export interface ValidationRun {
  id: string;
  patchId: string;
  status: 'running' | 'passed' | 'failed';
  buildPassed: boolean | null;
  testsPassed: boolean | null;
  analysisRegression: boolean | null;
  logs: string;
  startedAt: string;
  finishedAt: string | null;
}

interface ValidationRunRow {
  id: string;
  patch_id: string;
  status: ValidationRun['status'];
  build_passed: boolean | null;
  tests_passed: boolean | null;
  analysis_regression: boolean | null;
  logs: string;
  started_at: Date;
  finished_at: Date | null;
}

function mapValidationRun(row: ValidationRunRow): ValidationRun {
  return {
    id: row.id,
    patchId: row.patch_id,
    status: row.status,
    buildPassed: row.build_passed,
    testsPassed: row.tests_passed,
    analysisRegression: row.analysis_regression,
    logs: row.logs,
    startedAt: row.started_at.toISOString(),
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}

export async function createValidationRun(patchId: string): Promise<ValidationRun> {
  const result = await query<ValidationRunRow>(
    `INSERT INTO validation_runs (patch_id, status, logs)
     VALUES ($1, 'running', '')
     RETURNING *`,
    [patchId]
  );
  return mapValidationRun(result.rows[0]);
}

export async function findValidationRunById(id: string): Promise<ValidationRun | null> {
  const result = await query<ValidationRunRow>('SELECT * FROM validation_runs WHERE id = $1', [id]);
  return result.rows[0] ? mapValidationRun(result.rows[0]) : null;
}

export async function listValidationRunsForPatch(patchId: string): Promise<ValidationRun[]> {
  const result = await query<ValidationRunRow>(
    'SELECT * FROM validation_runs WHERE patch_id = $1 ORDER BY started_at DESC',
    [patchId]
  );
  return result.rows.map(mapValidationRun);
}

/** Appends to the run's log buffer rather than overwriting it. */
export async function appendValidationRunLog(id: string, chunk: string): Promise<void> {
  await query('UPDATE validation_runs SET logs = logs || $2 WHERE id = $1', [id, chunk]);
}

export async function finishValidationRun(
  id: string,
  params: {
    status: 'passed' | 'failed';
    buildPassed: boolean | null;
    testsPassed: boolean | null;
    analysisRegression: boolean | null;
  }
): Promise<void> {
  await query(
    `UPDATE validation_runs SET
       status = $2, build_passed = $3, tests_passed = $4, analysis_regression = $5,
       finished_at = now()
     WHERE id = $1`,
    [id, params.status, params.buildPassed, params.testsPassed, params.analysisRegression]
  );
}
