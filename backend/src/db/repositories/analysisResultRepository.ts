import { query } from '../pool.js';

/**
 * Repository helper for the `analysis_results` table — one row per
 * completed ANALYSIS stage of a scan, capturing the C++ engine's structural
 * output (dependency graph, call graph, circular dependency cycles, and
 * summary counters). Findings themselves live in the separate `findings`
 * table (see findingRepository.ts) since they have their own lifecycle
 * (status transitions, patches) independent of the raw analysis snapshot.
 */

interface AnalysisResultRow {
  id: string;
  scan_id: string;
  repository_id: string;
  engine_version: string | null;
  file_count: number | null;
  function_count: number | null;
  class_count: number | null;
  duration_ms: number | null;
  dependency_graph: unknown;
  call_graph: unknown;
  circular_dependencies: unknown;
  s3_ast_artifact_key: string | null;
  created_at: Date;
}

export interface AnalysisResult {
  id: string;
  scanId: string;
  repositoryId: string;
  engineVersion: string | null;
  fileCount: number | null;
  functionCount: number | null;
  classCount: number | null;
  durationMs: number | null;
  dependencyGraph: Array<{ from: string; to: string }>;
  callGraph: Array<{ caller: string; callee: string }>;
  circularDependencies: string[][];
  s3AstArtifactKey: string | null;
  createdAt: string;
}

function mapRow(row: AnalysisResultRow): AnalysisResult {
  return {
    id: row.id,
    scanId: row.scan_id,
    repositoryId: row.repository_id,
    engineVersion: row.engine_version,
    fileCount: row.file_count,
    functionCount: row.function_count,
    classCount: row.class_count,
    durationMs: row.duration_ms,
    dependencyGraph: (row.dependency_graph as Array<{ from: string; to: string }>) ?? [],
    callGraph: (row.call_graph as Array<{ caller: string; callee: string }>) ?? [],
    circularDependencies: (row.circular_dependencies as string[][]) ?? [],
    s3AstArtifactKey: row.s3_ast_artifact_key,
    createdAt: row.created_at.toISOString(),
  };
}

export interface NewAnalysisResultInput {
  scanId: string;
  repositoryId: string;
  engineVersion: string;
  fileCount: number;
  functionCount: number;
  classCount: number;
  durationMs: number;
  dependencyGraph: Array<{ from: string; to: string }>;
  callGraph: Array<{ caller: string; callee: string }>;
  circularDependencies: string[][];
  s3AstArtifactKey?: string | null;
}

export async function createAnalysisResult(input: NewAnalysisResultInput): Promise<AnalysisResult> {
  const result = await query<AnalysisResultRow>(
    `INSERT INTO analysis_results
       (scan_id, repository_id, engine_version, file_count, function_count, class_count,
        duration_ms, dependency_graph, call_graph, circular_dependencies, s3_ast_artifact_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING *`,
    [
      input.scanId,
      input.repositoryId,
      input.engineVersion,
      input.fileCount,
      input.functionCount,
      input.classCount,
      input.durationMs,
      JSON.stringify(input.dependencyGraph),
      JSON.stringify(input.callGraph),
      JSON.stringify(input.circularDependencies),
      input.s3AstArtifactKey ?? null,
    ]
  );
  return mapRow(result.rows[0]);
}

export async function findLatestAnalysisResultForScan(scanId: string): Promise<AnalysisResult | null> {
  const result = await query<AnalysisResultRow>(
    'SELECT * FROM analysis_results WHERE scan_id = $1 ORDER BY created_at DESC LIMIT 1',
    [scanId]
  );
  return result.rows[0] ? mapRow(result.rows[0]) : null;
}
