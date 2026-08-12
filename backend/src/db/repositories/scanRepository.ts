import { query, withTransaction } from '../pool.js';
import type { Scan, ScanStage, ScanStageName, ScanStatus } from '../../types/domain.js';

interface ScanRow {
  id: string;
  repository_id: string;
  triggered_by: 'webhook' | 'manual' | 'schedule';
  branch: string;
  commit_sha: string;
  status: ScanStatus;
  error_message: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  s3_snapshot_key: string | null;
}

interface StageRow {
  id: string;
  scan_id: string;
  name: ScanStageName;
  status: ScanStatus;
  progress: number;
  message: string | null;
  metadata: Record<string, unknown> | null;
  started_at: Date | null;
  finished_at: Date | null;
}

interface FindingCountRow {
  total: string;
  critical: string;
  high: string;
  medium: string;
  low: string;
}

const STAGE_NAMES: ScanStageName[] = [
  'QUEUED',
  'INGESTION',
  'ANALYSIS',
  'EMBEDDING',
  'AI_REMEDIATION',
  'VALIDATION',
  'PR_CREATION',
  'COMPLETED',
];

function mapStage(row: StageRow): ScanStage {
  return {
    id: row.id,
    scanId: row.scan_id,
    name: row.name,
    status: row.status,
    progress: row.progress,
    message: row.message,
    metadata: row.metadata,
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}

async function mapScan(row: ScanRow): Promise<Scan> {
  const stagesResult = await query<StageRow>(
    'SELECT * FROM scan_stages WHERE scan_id = $1 ORDER BY started_at NULLS LAST',
    [row.id]
  );
  const stageByName = new Map(stagesResult.rows.map((s) => [s.name, s]));
  const orderedStages = STAGE_NAMES.filter((n) => stageByName.has(n)).map((n) =>
    mapStage(stageByName.get(n)!)
  );

  const countsResult = await query<FindingCountRow>(
    `SELECT
       COUNT(*) AS total,
       COUNT(*) FILTER (WHERE severity = 'critical') AS critical,
       COUNT(*) FILTER (WHERE severity = 'high') AS high,
       COUNT(*) FILTER (WHERE severity = 'medium') AS medium,
       COUNT(*) FILTER (WHERE severity = 'low') AS low
     FROM findings WHERE scan_id = $1`,
    [row.id]
  );
  const counts = countsResult.rows[0];

  return {
    id: row.id,
    repositoryId: row.repository_id,
    triggeredBy: row.triggered_by,
    branch: row.branch,
    commitSha: row.commit_sha,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
    stages: orderedStages,
    findingsCount: Number(counts?.total ?? 0),
    criticalCount: Number(counts?.critical ?? 0),
    highCount: Number(counts?.high ?? 0),
    mediumCount: Number(counts?.medium ?? 0),
    lowCount: Number(counts?.low ?? 0),
    errorMessage: row.error_message,
    s3SnapshotKey: row.s3_snapshot_key,
  };
}

export async function createScan(params: {
  repositoryId: string;
  triggeredBy: 'webhook' | 'manual' | 'schedule';
  triggeredByUserId?: string | null;
  branch: string;
  commitSha: string;
}): Promise<Scan> {
  return withTransaction(async (client) => {
    const scanResult = await client.query<ScanRow>(
      `INSERT INTO scans (repository_id, triggered_by, triggered_by_user_id, branch, commit_sha, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')
       RETURNING *`,
      [params.repositoryId, params.triggeredBy, params.triggeredByUserId ?? null, params.branch, params.commitSha]
    );
    const scan = scanResult.rows[0];
    await client.query(
      `INSERT INTO scan_stages (scan_id, name, status) VALUES ($1, 'QUEUED', 'pending')`,
      [scan.id]
    );
    return mapScan(scan);
  });
}

export async function findScanById(id: string): Promise<Scan | null> {
  const result = await query<ScanRow>('SELECT * FROM scans WHERE id = $1', [id]);
  return result.rows[0] ? mapScan(result.rows[0]) : null;
}

export async function listScans(filter: { repositoryId?: string; limit?: number }): Promise<Scan[]> {
  const limit = filter.limit ?? 50;
  const result = filter.repositoryId
    ? await query<ScanRow>(
        'SELECT * FROM scans WHERE repository_id = $1 ORDER BY created_at DESC LIMIT $2',
        [filter.repositoryId, limit]
      )
    : await query<ScanRow>('SELECT * FROM scans ORDER BY created_at DESC LIMIT $1', [limit]);
  return Promise.all(result.rows.map(mapScan));
}

export async function updateScanStatus(
  scanId: string,
  status: ScanStatus,
  opts?: { errorMessage?: string | null; started?: boolean; finished?: boolean }
): Promise<void> {
  await query(
    `UPDATE scans SET
       status = $2,
       error_message = COALESCE($3, error_message),
       started_at = CASE WHEN $4 THEN now() ELSE started_at END,
       finished_at = CASE WHEN $5 THEN now() ELSE finished_at END
     WHERE id = $1`,
    [scanId, status, opts?.errorMessage ?? null, Boolean(opts?.started), Boolean(opts?.finished)]
  );
}

/**
 * Records the S3 object key of a scan's archived repository snapshot after
 * a real, successful upload (see `services/s3Service.ts`). Left `NULL`
 * (never fabricated) whenever AWS S3 is not configured or upload fails.
 */
export async function updateScanS3SnapshotKey(scanId: string, s3SnapshotKey: string): Promise<void> {
  await query('UPDATE scans SET s3_snapshot_key = $2 WHERE id = $1', [scanId, s3SnapshotKey]);
}

export async function upsertScanStage(
  scanId: string,
  name: ScanStageName,
  update: {
    status?: ScanStatus;
    progress?: number;
    message?: string | null;
    metadata?: Record<string, unknown> | null;
    started?: boolean;
    finished?: boolean;
  }
): Promise<void> {
  await query(
    `INSERT INTO scan_stages (scan_id, name, status, progress, message, metadata, started_at, finished_at)
     VALUES ($1, $2, COALESCE($3, 'pending'), COALESCE($4, 0), $5, $6,
             CASE WHEN $7 THEN now() ELSE NULL END, CASE WHEN $8 THEN now() ELSE NULL END)
     ON CONFLICT (scan_id, name) DO UPDATE SET
       status = COALESCE($3, scan_stages.status),
       progress = COALESCE($4, scan_stages.progress),
       message = COALESCE($5, scan_stages.message),
       metadata = COALESCE($6, scan_stages.metadata),
       started_at = CASE WHEN $7 THEN now() ELSE scan_stages.started_at END,
       finished_at = CASE WHEN $8 THEN now() ELSE scan_stages.finished_at END`,
    [
      scanId,
      name,
      update.status ?? null,
      update.progress ?? null,
      update.message ?? null,
      update.metadata ? JSON.stringify(update.metadata) : null,
      Boolean(update.started),
      Boolean(update.finished),
    ]
  );
}
