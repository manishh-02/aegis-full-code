import { query } from '../pool.js';
import type { PullRequest } from '../../types/domain.js';

interface PullRequestRow {
  id: string;
  repository_id: string;
  patch_id: string | null;
  github_pr_number: number;
  html_url: string;
  title: string;
  branch_name: string;
  status: PullRequest['status'];
  created_at: Date;
}

function mapPullRequest(row: PullRequestRow): PullRequest {
  return {
    id: row.id,
    repositoryId: row.repository_id,
    patchId: row.patch_id,
    githubPrNumber: row.github_pr_number,
    htmlUrl: row.html_url,
    title: row.title,
    branchName: row.branch_name,
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}

export async function createPullRequest(params: {
  repositoryId: string;
  patchId: string | null;
  githubPrNumber: number;
  htmlUrl: string;
  title: string;
  branchName: string;
}): Promise<PullRequest> {
  const result = await query<PullRequestRow>(
    `INSERT INTO pull_requests (repository_id, patch_id, github_pr_number, html_url, title, branch_name)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      params.repositoryId,
      params.patchId,
      params.githubPrNumber,
      params.htmlUrl,
      params.title,
      params.branchName,
    ]
  );
  return mapPullRequest(result.rows[0]);
}

export async function listPullRequests(filter: {
  repositoryId?: string;
  limit?: number;
}): Promise<PullRequest[]> {
  const limit = filter.limit ?? 100;
  const result = filter.repositoryId
    ? await query<PullRequestRow>(
        'SELECT * FROM pull_requests WHERE repository_id = $1 ORDER BY created_at DESC LIMIT $2',
        [filter.repositoryId, limit]
      )
    : await query<PullRequestRow>('SELECT * FROM pull_requests ORDER BY created_at DESC LIMIT $1', [
        limit,
      ]);
  return result.rows.map(mapPullRequest);
}

export async function findPullRequestById(id: string): Promise<PullRequest | null> {
  const result = await query<PullRequestRow>('SELECT * FROM pull_requests WHERE id = $1', [id]);
  return result.rows[0] ? mapPullRequest(result.rows[0]) : null;
}

export async function updatePullRequestStatus(
  id: string,
  status: PullRequest['status']
): Promise<void> {
  await query('UPDATE pull_requests SET status = $2, updated_at = now() WHERE id = $1', [
    id,
    status,
  ]);
}
