import { Octokit } from '@octokit/rest';
import { isGithubOAuthConfigured } from '../config/env.js';
import { IntegrationNotConfiguredError, UpstreamServiceError } from '../utils/errors.js';
import { parseUnifiedDiff, applyFileDiff, type FileDiff } from '../utils/diffParser.js';

/**
 * Thin wrapper around Octokit for user-token-scoped GitHub operations
 * (listing the authenticated user's repos, creating branches/commits/PRs).
 * All methods require a per-user GitHub access token; none of this touches
 * the GitHub App / installation flow (see githubAppService.ts for that).
 *
 * NOTE: user OAuth access tokens are not yet persisted (see
 * githubOAuthService.ts comment) — until that lands, callers of
 * `listUserRepositories` etc. must pass a token obtained fresh from the
 * session. This module still fully validates configuration and never
 * fabricates a response.
 */
export function assertGithubOAuthConfigured(): void {
  if (!isGithubOAuthConfigured()) {
    throw new IntegrationNotConfiguredError('GitHub OAuth', [
      'GITHUB_CLIENT_ID',
      'GITHUB_CLIENT_SECRET',
    ]);
  }
}

export interface GithubRepoSummary {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  private: boolean;
  description: string | null;
  html_url: string;
  default_branch: string;
  language: string | null;
}

export async function listUserRepositories(userAccessToken: string): Promise<GithubRepoSummary[]> {
  assertGithubOAuthConfigured();
  const octokit = new Octokit({ auth: userAccessToken });
  try {
    const response = await octokit.repos.listForAuthenticatedUser({
      per_page: 100,
      sort: 'updated',
    });
    return response.data.map((r) => ({
      id: r.id,
      full_name: r.full_name,
      name: r.name,
      owner: { login: r.owner.login },
      private: r.private,
      description: r.description,
      html_url: r.html_url,
      default_branch: r.default_branch ?? 'main',
      language: r.language ?? null,
    }));
  } catch (err) {
    throw new UpstreamServiceError('GitHub API', 'Failed to list repositories for user', err);
  }
}

export async function createWebhook(params: {
  userAccessToken: string;
  owner: string;
  repo: string;
  webhookUrl: string;
  secret: string;
}): Promise<number> {
  assertGithubOAuthConfigured();
  const octokit = new Octokit({ auth: params.userAccessToken });
  try {
    const response = await octokit.repos.createWebhook({
      owner: params.owner,
      repo: params.repo,
      config: {
        url: params.webhookUrl,
        content_type: 'json',
        secret: params.secret,
      },
      events: ['push', 'pull_request'],
    });
    return response.data.id;
  } catch (err) {
    throw new UpstreamServiceError('GitHub API', 'Failed to create webhook', err);
  }
}

export async function createBranch(params: {
  userAccessToken: string;
  owner: string;
  repo: string;
  branchName: string;
  fromSha: string;
}): Promise<void> {
  const octokit = new Octokit({ auth: params.userAccessToken });
  try {
    await octokit.git.createRef({
      owner: params.owner,
      repo: params.repo,
      ref: `refs/heads/${params.branchName}`,
      sha: params.fromSha,
    });
  } catch (err) {
    throw new UpstreamServiceError('GitHub API', 'Failed to create branch', err);
  }
}

export async function createPullRequest(params: {
  userAccessToken: string;
  owner: string;
  repo: string;
  title: string;
  body: string;
  head: string;
  base: string;
}): Promise<{ number: number; html_url: string }> {
  const octokit = new Octokit({ auth: params.userAccessToken });
  try {
    const response = await octokit.pulls.create({
      owner: params.owner,
      repo: params.repo,
      title: params.title,
      body: params.body,
      head: params.head,
      base: params.base,
    });
    return { number: response.data.number, html_url: response.data.html_url };
  } catch (err) {
    throw new UpstreamServiceError('GitHub API', 'Failed to create pull request', err);
  }
}

/**
 * Resolves the current HEAD commit SHA of a branch (typically the
 * repository's default branch) — used by the PR-creation worker as the
 * base point to branch a fix off of.
 */
export async function getDefaultBranchHeadSha(params: {
  userAccessToken: string;
  owner: string;
  repo: string;
  branch: string;
}): Promise<string> {
  const octokit = new Octokit({ auth: params.userAccessToken });
  try {
    const response = await octokit.repos.getBranch({
      owner: params.owner,
      repo: params.repo,
      branch: params.branch,
    });
    return response.data.commit.sha;
  } catch (err) {
    throw new UpstreamServiceError('GitHub API', `Failed to resolve HEAD of branch ${params.branch}`, err);
  }
}

/**
 * Fetches a single file's current raw text content from a given ref
 * (branch/commit SHA), or `null` if the file does not exist at that ref
 * (a legitimate case for a diff that CREATES a new file).
 */
async function fetchFileContent(
  octokit: Octokit,
  params: { owner: string; repo: string; path: string; ref: string }
): Promise<string | null> {
  try {
    const response = await octokit.repos.getContent({
      owner: params.owner,
      repo: params.repo,
      path: params.path,
      ref: params.ref,
    });
    const data = response.data;
    if (Array.isArray(data) || data.type !== 'file' || typeof data.content !== 'string') {
      throw new Error(`Path ${params.path} did not resolve to a single file at ref ${params.ref}`);
    }
    return Buffer.from(data.content, 'base64').toString('utf-8');
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 404) return null; // file does not exist at this ref — new file case
    throw err;
  }
}

/**
 * Commits one or more file edits (parsed from a unified diff, applied
 * in-memory against each file's current content) to a branch as a single
 * real Git commit, using the low-level Git Data API so multi-file changes
 * land atomically in one commit — the Contents API only supports one file
 * per call, which would produce one commit per file and is not what a
 * real PR from a human contributor looks like.
 *
 * Real steps (all real GitHub API calls, no simulation):
 *  1. For each touched file, fetch its current content at `baseSha` (or
 *     `null` for a new file) and apply the diff's parsed hunks in-memory
 *     to compute the new full content (or `null` for a deleted file).
 *  2. Create a Git blob for each new/changed file's new content.
 *  3. Create a new Git tree based on `baseSha`'s tree, with the changed
 *     blobs added/updated (and deleted files removed via `sha: null`).
 *  4. Create a Git commit pointing at that tree, with `baseSha` as parent.
 *  5. Update the branch's ref to point at the new commit.
 *
 * Returns the new commit's SHA.
 */
export async function commitFilesToBranch(params: {
  userAccessToken: string;
  owner: string;
  repo: string;
  branchName: string;
  baseSha: string;
  commitMessage: string;
  fileEdits: FileDiff[];
}): Promise<string> {
  const octokit = new Octokit({ auth: params.userAccessToken });
  try {
    const treeEntries: Array<{
      path: string;
      mode: '100644';
      type: 'blob';
      sha: string | null;
    }> = [];

    for (const fileDiff of params.fileEdits) {
      const targetPath = fileDiff.newPath ?? fileDiff.oldPath;
      if (!targetPath) continue; // should not happen — a diff must touch at least one named path

      if (fileDiff.isDeletedFile) {
        treeEntries.push({ path: targetPath, mode: '100644', type: 'blob', sha: null });
        continue;
      }

      const currentContent = fileDiff.isNewFile
        ? null
        : await fetchFileContent(octokit, {
            owner: params.owner,
            repo: params.repo,
            path: fileDiff.oldPath ?? targetPath,
            ref: params.baseSha,
          });

      const newContent = applyFileDiff(fileDiff, currentContent);
      if (newContent === null) continue; // deleted — already handled above

      const blob = await octokit.git.createBlob({
        owner: params.owner,
        repo: params.repo,
        content: Buffer.from(newContent, 'utf-8').toString('base64'),
        encoding: 'base64',
      });

      treeEntries.push({ path: targetPath, mode: '100644', type: 'blob', sha: blob.data.sha });
    }

    if (treeEntries.length === 0) {
      throw new Error('No file edits resolved to a tree entry — nothing to commit');
    }

    const baseCommit = await octokit.git.getCommit({
      owner: params.owner,
      repo: params.repo,
      commit_sha: params.baseSha,
    });

    const newTree = await octokit.git.createTree({
      owner: params.owner,
      repo: params.repo,
      base_tree: baseCommit.data.tree.sha,
      tree: treeEntries,
    });

    const newCommit = await octokit.git.createCommit({
      owner: params.owner,
      repo: params.repo,
      message: params.commitMessage,
      tree: newTree.data.sha,
      parents: [params.baseSha],
    });

    await octokit.git.updateRef({
      owner: params.owner,
      repo: params.repo,
      ref: `heads/${params.branchName}`,
      sha: newCommit.data.sha,
    });

    return newCommit.data.sha;
  } catch (err) {
    throw new UpstreamServiceError('GitHub API', 'Failed to commit file edits to branch', err);
  }
}

// Re-exported so callers (prCreationService.ts) can parse a patch's diff
// without importing diffParser.ts directly, keeping the diff-format
// knowledge co-located with the API that consumes it.
export { parseUnifiedDiff };
