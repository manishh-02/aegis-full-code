import { Octokit } from '@octokit/rest';
import { isGithubOAuthConfigured } from '../config/env.js';
import { IntegrationNotConfiguredError, UpstreamServiceError } from '../utils/errors.js';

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
