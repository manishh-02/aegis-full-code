import { query } from '../pool.js';
import type { AutoRemediationSettings, FindingSeverity, Repository, RepositoryStats } from '../../types/domain.js';

interface RepoRow {
  id: string;
  owner_id: string;
  github_repo_id: string;
  full_name: string;
  name: string;
  owner: string;
  default_branch: string;
  is_private: boolean;
  description: string | null;
  html_url: string;
  installation_id: string | null;
  webhook_id: string | null;
  webhook_active: boolean;
  language: string | null;
  auto_remediate: boolean;
  auto_remediate_min_severity: FindingSeverity;
  auto_remediate_min_confidence: number;
  max_auto_remediations_per_scan: number;
  auto_pr_enabled: boolean;
  max_auto_prs_per_scan: number;
  created_at: Date;
  updated_at: Date;
}

interface StatsRow {
  repository_id: string;
  file_count: number;
  function_count: number;
  class_count: number;
  lines_of_code: number;
  dependency_count: number;
  last_scan_at: Date | null;
  total_findings: string;
  critical_findings: string;
  open_pull_requests: string;
}

function mapAutoRemediation(row: RepoRow): AutoRemediationSettings {
  return {
    autoRemediate: row.auto_remediate,
    autoRemediateMinSeverity: row.auto_remediate_min_severity,
    autoRemediateMinConfidence: row.auto_remediate_min_confidence,
    maxAutoRemediationsPerScan: row.max_auto_remediations_per_scan,
    autoPrEnabled: row.auto_pr_enabled,
    maxAutoPrsPerScan: row.max_auto_prs_per_scan,
  };
}

function mapRepo(row: RepoRow, stats?: StatsRow): Repository {
  return {
    id: row.id,
    ownerId: row.owner_id,
    githubRepoId: Number(row.github_repo_id),
    fullName: row.full_name,
    name: row.name,
    owner: row.owner,
    defaultBranch: row.default_branch,
    private: row.is_private,
    description: row.description,
    htmlUrl: row.html_url,
    installationId: row.installation_id ? Number(row.installation_id) : null,
    webhookId: row.webhook_id ? Number(row.webhook_id) : null,
    webhookActive: row.webhook_active,
    language: row.language,
    stats: stats ? mapStats(stats) : null,
    autoRemediation: mapAutoRemediation(row),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapStats(row: StatsRow): RepositoryStats {
  return {
    fileCount: row.file_count,
    functionCount: row.function_count,
    classCount: row.class_count,
    linesOfCode: row.lines_of_code,
    dependencyCount: row.dependency_count,
    lastScanAt: row.last_scan_at ? row.last_scan_at.toISOString() : null,
    totalFindings: Number(row.total_findings ?? 0),
    criticalFindings: Number(row.critical_findings ?? 0),
    openPullRequests: Number(row.open_pull_requests ?? 0),
  };
}

const STATS_JOIN_SQL = `
  SELECT
    rs.repository_id,
    COALESCE(rs.file_count, 0) AS file_count,
    COALESCE(rs.function_count, 0) AS function_count,
    COALESCE(rs.class_count, 0) AS class_count,
    COALESCE(rs.lines_of_code, 0) AS lines_of_code,
    COALESCE(rs.dependency_count, 0) AS dependency_count,
    rs.last_scan_at,
    (SELECT COUNT(*) FROM findings f WHERE f.repository_id = rs.repository_id AND f.status != 'resolved') AS total_findings,
    (SELECT COUNT(*) FROM findings f WHERE f.repository_id = rs.repository_id AND f.severity = 'critical' AND f.status != 'resolved') AS critical_findings,
    (SELECT COUNT(*) FROM pull_requests pr WHERE pr.repository_id = rs.repository_id AND pr.status = 'open') AS open_pull_requests
  FROM repository_stats rs
  WHERE rs.repository_id = $1
`;

export async function listRepositoriesForOwner(ownerId: string): Promise<Repository[]> {
  const repos = await query<RepoRow>(
    'SELECT * FROM repositories WHERE owner_id = $1 ORDER BY created_at DESC',
    [ownerId]
  );
  const results: Repository[] = [];
  for (const row of repos.rows) {
    const statsResult = await query<StatsRow>(STATS_JOIN_SQL, [row.id]);
    results.push(mapRepo(row, statsResult.rows[0]));
  }
  return results;
}

export async function findRepositoryById(id: string): Promise<Repository | null> {
  const repoResult = await query<RepoRow>('SELECT * FROM repositories WHERE id = $1', [id]);
  if (!repoResult.rows[0]) return null;
  const statsResult = await query<StatsRow>(STATS_JOIN_SQL, [id]);
  return mapRepo(repoResult.rows[0], statsResult.rows[0]);
}

export async function findRepositoryByGithubId(
  ownerId: string,
  githubRepoId: number
): Promise<Repository | null> {
  const result = await query<RepoRow>(
    'SELECT * FROM repositories WHERE owner_id = $1 AND github_repo_id = $2',
    [ownerId, githubRepoId]
  );
  return result.rows[0] ? mapRepo(result.rows[0]) : null;
}

/**
 * Cross-owner lookup by the numeric GitHub repository ID. Unlike
 * `findRepositoryByGithubId`, this is NOT scoped to a single owner — it is
 * used by the GitHub webhook receiver, which only knows the GitHub repo ID
 * from the payload and has no notion of "the current user". Multiple Aegis
 * users can independently import the same underlying GitHub repository
 * (the DB's uniqueness constraint is `(owner_id, github_repo_id)`, not
 * `github_repo_id` alone), so this can legitimately return more than one row
 * — the webhook receiver triggers a scan for every Aegis-tracked repository
 * record that matches, one per owner.
 */
export async function listRepositoriesByGithubId(githubRepoId: number): Promise<Repository[]> {
  const result = await query<RepoRow>(
    'SELECT * FROM repositories WHERE github_repo_id = $1',
    [githubRepoId]
  );
  return Promise.all(result.rows.map((row) => mapRepo(row)));
}

export async function createRepository(params: {
  ownerId: string;
  githubRepoId: number;
  fullName: string;
  name: string;
  owner: string;
  defaultBranch: string;
  isPrivate: boolean;
  description: string | null;
  htmlUrl: string;
  installationId: number | null;
  language: string | null;
}): Promise<Repository> {
  const result = await query<RepoRow>(
    `INSERT INTO repositories
       (owner_id, github_repo_id, full_name, name, owner, default_branch, is_private,
        description, html_url, installation_id, language)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING *`,
    [
      params.ownerId,
      params.githubRepoId,
      params.fullName,
      params.name,
      params.owner,
      params.defaultBranch,
      params.isPrivate,
      params.description,
      params.htmlUrl,
      params.installationId,
      params.language,
    ]
  );
  await query(
    `INSERT INTO repository_stats (repository_id) VALUES ($1) ON CONFLICT DO NOTHING`,
    [result.rows[0].id]
  );
  return mapRepo(result.rows[0]);
}

export async function setWebhookInfo(
  repositoryId: string,
  webhookId: number | null,
  active: boolean
): Promise<void> {
  await query(
    `UPDATE repositories SET webhook_id = $2, webhook_active = $3, updated_at = now() WHERE id = $1`,
    [repositoryId, webhookId, active]
  );
}

/**
 * Partial update of a repository's automatic-remediation configuration.
 * Backs `PATCH /api/repositories/:id/auto-remediation-settings` — every
 * field is optional so the frontend Settings page can send only the fields
 * the user actually changed. `COALESCE` on the SQL side means `undefined`
 * (mapped to `null` here) leaves the existing DB value untouched.
 */
export async function updateAutoRemediationSettings(
  repositoryId: string,
  update: Partial<AutoRemediationSettings>
): Promise<Repository | null> {
  await query(
    `UPDATE repositories SET
       auto_remediate = COALESCE($2, auto_remediate),
       auto_remediate_min_severity = COALESCE($3, auto_remediate_min_severity),
       auto_remediate_min_confidence = COALESCE($4, auto_remediate_min_confidence),
       max_auto_remediations_per_scan = COALESCE($5, max_auto_remediations_per_scan),
       auto_pr_enabled = COALESCE($6, auto_pr_enabled),
       max_auto_prs_per_scan = COALESCE($7, max_auto_prs_per_scan),
       updated_at = now()
     WHERE id = $1`,
    [
      repositoryId,
      update.autoRemediate ?? null,
      update.autoRemediateMinSeverity ?? null,
      update.autoRemediateMinConfidence ?? null,
      update.maxAutoRemediationsPerScan ?? null,
      update.autoPrEnabled ?? null,
      update.maxAutoPrsPerScan ?? null,
    ]
  );
  return findRepositoryById(repositoryId);
}

export async function updateRepositoryStats(
  repositoryId: string,
  stats: Partial<{
    fileCount: number;
    functionCount: number;
    classCount: number;
    linesOfCode: number;
    dependencyCount: number;
    lastScanAt: Date;
  }>
): Promise<void> {
  await query(
    `UPDATE repository_stats SET
       file_count = COALESCE($2, file_count),
       function_count = COALESCE($3, function_count),
       class_count = COALESCE($4, class_count),
       lines_of_code = COALESCE($5, lines_of_code),
       dependency_count = COALESCE($6, dependency_count),
       last_scan_at = COALESCE($7, last_scan_at),
       updated_at = now()
     WHERE repository_id = $1`,
    [
      repositoryId,
      stats.fileCount,
      stats.functionCount,
      stats.classCount,
      stats.linesOfCode,
      stats.dependencyCount,
      stats.lastScanAt,
    ]
  );
}
