import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import {
  listRepositoriesForOwner,
  findRepositoryById,
  findRepositoryByGithubId,
  createRepository,
  setWebhookInfo,
} from '../db/repositories/repositoryRepository.js';
import { createScan } from '../db/repositories/scanRepository.js';
import { getGithubAccessTokenForUser } from '../db/repositories/githubConnectionRepository.js';
import * as githubApi from '../services/githubApiService.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import { ingestionQueue } from '../queues/definitions.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import { config } from '../config/env.js';

export const repositoriesRouter = Router();
repositoriesRouter.use(requireAuth);

repositoriesRouter.get('/', async (req, res, next) => {
  try {
    const repos = await listRepositoriesForOwner(req.user!.id);
    res.json(repos);
  } catch (err) {
    next(err);
  }
});

repositoriesRouter.get('/:id', async (req, res, next) => {
  try {
    const repo = await findRepositoryById(req.params.id);
    if (!repo) throw new NotFoundError('Repository');
    if (repo.ownerId !== req.user!.id) throw new AuthorizationError();
    res.json(repo);
  } catch (err) {
    next(err);
  }
});

const importSchema = z.object({
  githubRepoId: z.number().int().positive(),
  fullName: z.string().min(1),
});

repositoriesRouter.post('/import', async (req, res, next) => {
  try {
    const body = importSchema.parse(req.body);
    const token = await getGithubAccessTokenForUser(req.user!.id);
    if (!token) {
      throw new ValidationError(
        'No GitHub connection found for this account — connect GitHub first via /api/auth/github'
      );
    }

    const existing = await findRepositoryByGithubId(req.user!.id, body.githubRepoId);
    if (existing) {
      res.json(existing);
      return;
    }

    const [owner, name] = body.fullName.split('/');
    if (!owner || !name) throw new ValidationError('fullName must be in "owner/repo" format');

    const githubRepos = await githubApi.listUserRepositories(token);
    const match = githubRepos.find((r) => r.id === body.githubRepoId);
    if (!match) {
      throw new ValidationError('Repository not found among the authenticated GitHub account\'s repositories');
    }

    const repo = await createRepository({
      ownerId: req.user!.id,
      githubRepoId: match.id,
      fullName: match.full_name,
      name: match.name,
      owner: match.owner.login,
      defaultBranch: match.default_branch,
      isPrivate: match.private,
      description: match.description,
      htmlUrl: match.html_url,
      installationId: null,
      language: match.language,
    });

    // Best-effort webhook registration — a failure here does not fail the
    // import; webhookActive simply stays false and manual scans still work.
    if (config.GITHUB_WEBHOOK_SECRET) {
      try {
        const webhookUrl = `${config.PUBLIC_BASE_URL}/api/webhooks/github`;
        const webhookId = await githubApi.createWebhook({
          userAccessToken: token,
          owner: match.owner.login,
          repo: match.name,
          webhookUrl,
          secret: config.GITHUB_WEBHOOK_SECRET,
        });
        await setWebhookInfo(repo.id, webhookId, true);
      } catch {
        // logged inside githubApiService; import still succeeds
      }
    }

    const refreshed = await findRepositoryById(repo.id);
    res.status(201).json(refreshed);
  } catch (err) {
    next(err);
  }
});

repositoriesRouter.post('/:id/scans', async (req, res, next) => {
  try {
    const repo = await findRepositoryById(req.params.id);
    if (!repo) throw new NotFoundError('Repository');
    if (repo.ownerId !== req.user!.id) throw new AuthorizationError();

    const token = await getGithubAccessTokenForUser(req.user!.id);
    if (!token) {
      throw new ValidationError('No GitHub connection found — cannot resolve latest commit SHA');
    }

    // Resolve the current HEAD commit SHA of the default branch via GitHub
    // so the scan is pinned to a real, resolvable commit.
    const { Octokit } = await import('@octokit/rest');
    const octokit = new Octokit({ auth: token });
    const branchInfo = await octokit.repos.getBranch({
      owner: repo.owner,
      repo: repo.name,
      branch: repo.defaultBranch,
    });

    const scan = await createScan({
      repositoryId: repo.id,
      triggeredBy: 'manual',
      triggeredByUserId: req.user!.id,
      branch: repo.defaultBranch,
      commitSha: branchInfo.data.commit.sha,
    });

    await ingestionQueue.add('ingest', {
      scanId: scan.id,
      repositoryId: repo.id,
      branch: repo.defaultBranch,
      commitSha: branchInfo.data.commit.sha,
    });

    await publishScanEvent('SCAN_STARTED', scan.id, repo.id, { triggeredBy: 'manual' });

    res.status(201).json(scan);
  } catch (err) {
    next(err);
  }
});
