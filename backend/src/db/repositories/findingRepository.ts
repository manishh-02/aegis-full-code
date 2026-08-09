import crypto from 'crypto';
import { query, withTransaction } from '../pool.js';
import type {
  Finding,
  FindingCategory,
  FindingEvidence,
  FindingSeverity,
  FindingStatus,
  Patch,
} from '../../types/domain.js';

interface FindingRow {
  id: string;
  scan_id: string;
  repository_id: string;
  rule_id: string;
  category: FindingCategory;
  severity: FindingSeverity;
  title: string;
  description: string;
  file_path: string;
  start_line: number;
  end_line: number;
  status: FindingStatus;
  cwe: string | null;
  confidence: number;
  created_at: Date;
}

interface EvidenceRow {
  file_path: string;
  start_line: number;
  end_line: number;
  snippet: string;
  note: string | null;
}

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

function mapEvidence(row: EvidenceRow): FindingEvidence {
  return {
    filePath: row.file_path,
    startLine: row.start_line,
    endLine: row.end_line,
    snippet: row.snippet,
    note: row.note,
  };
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

async function mapFinding(row: FindingRow): Promise<Finding> {
  const evidenceResult = await query<EvidenceRow>(
    'SELECT * FROM finding_evidence WHERE finding_id = $1 ORDER BY created_at',
    [row.id]
  );
  const patchResult = await query<PatchRow>(
    'SELECT * FROM patches WHERE finding_id = $1 ORDER BY created_at DESC LIMIT 1',
    [row.id]
  );
  return {
    id: row.id,
    scanId: row.scan_id,
    repositoryId: row.repository_id,
    ruleId: row.rule_id,
    category: row.category,
    severity: row.severity,
    title: row.title,
    description: row.description,
    filePath: row.file_path,
    startLine: row.start_line,
    endLine: row.end_line,
    status: row.status,
    evidence: evidenceResult.rows.map(mapEvidence),
    cwe: row.cwe,
    confidence: row.confidence,
    createdAt: row.created_at.toISOString(),
    patch: patchResult.rows[0] ? mapPatch(patchResult.rows[0]) : null,
  };
}

export function computeFindingFingerprint(params: {
  repositoryId: string;
  ruleId: string;
  filePath: string;
  startLine: number;
}): string {
  return crypto
    .createHash('sha256')
    .update(`${params.repositoryId}:${params.ruleId}:${params.filePath}:${params.startLine}`)
    .digest('hex');
}

export interface NewFindingInput {
  scanId: string;
  repositoryId: string;
  ruleId: string;
  category: FindingCategory;
  severity: FindingSeverity;
  title: string;
  description: string;
  filePath: string;
  startLine: number;
  endLine: number;
  cwe: string | null;
  confidence: number;
  evidence: FindingEvidence[];
}

export async function createFinding(input: NewFindingInput): Promise<Finding> {
  const fingerprint = computeFindingFingerprint(input);
  return withTransaction(async (client) => {
    const result = await client.query<FindingRow>(
      `INSERT INTO findings
         (scan_id, repository_id, rule_id, category, severity, title, description,
          file_path, start_line, end_line, cwe, confidence, fingerprint, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'open')
       RETURNING *`,
      [
        input.scanId,
        input.repositoryId,
        input.ruleId,
        input.category,
        input.severity,
        input.title,
        input.description,
        input.filePath,
        input.startLine,
        input.endLine,
        input.cwe,
        input.confidence,
        fingerprint,
      ]
    );
    const finding = result.rows[0];
    for (const ev of input.evidence) {
      await client.query(
        `INSERT INTO finding_evidence (finding_id, file_path, start_line, end_line, snippet, note)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [finding.id, ev.filePath, ev.startLine, ev.endLine, ev.snippet, ev.note]
      );
    }
    return mapFinding(finding);
  });
}

export async function findFindingById(id: string): Promise<Finding | null> {
  const result = await query<FindingRow>('SELECT * FROM findings WHERE id = $1', [id]);
  return result.rows[0] ? mapFinding(result.rows[0]) : null;
}

export async function listFindings(filter: {
  repositoryId?: string;
  scanId?: string;
  severity?: string;
  limit?: number;
}): Promise<Finding[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filter.repositoryId) {
    params.push(filter.repositoryId);
    conditions.push(`repository_id = $${params.length}`);
  }
  if (filter.scanId) {
    params.push(filter.scanId);
    conditions.push(`scan_id = $${params.length}`);
  }
  if (filter.severity) {
    params.push(filter.severity);
    conditions.push(`severity = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(filter.limit ?? 200);
  const result = await query<FindingRow>(
    `SELECT * FROM findings ${where} ORDER BY
       CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
       created_at DESC
     LIMIT $${params.length}`,
    params
  );
  return Promise.all(result.rows.map(mapFinding));
}

export async function updateFindingStatus(id: string, status: FindingStatus): Promise<void> {
  await query('UPDATE findings SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
}
