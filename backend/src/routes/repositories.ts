import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import {
  listRepositoriesForOwner,
  findRepositoryById,
  findRepositoryByGithubId,
  createRepository,
  setWebhookInfo,
  updateAutoRemediationSettings,
} from '../db/repositories/repositoryRepository.js';
import { createScan } from '../db/repositories/scanRepository.js';
import { getGithubAccessTokenForUser } from '../db/repositories/githubConnectionRepository.js';
import * as githubApi from '../services/githubApiService.js';
import { AuthenticationError, AuthorizationError, NotFoundError, UpstreamServiceError, ValidationError } from '../utils/errors.js';
import { ingestionQueue } from '../queues/definitions.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import type { Repository, Scan } from '../types/domain.js';

/**
 * Shared scan-creation logic used by both the manual "Start Scan" button
 * (`POST /:id/scans`) and the automatic scan-on-import flow
 * (`POST /import`, see below). Resolves the current HEAD commit SHA of the
 * repository's default branch via GitHub, creates a real `scans` row pinned
 * to that commit, enqueues the real `aegis-ingestion` job that kicks off the
 * rest of the pipeline, and publishes the `SCAN_STARTED` WebSocket event so
 * the frontend's live pipeline view picks it up immediately — regardless of
 * whether the scan was started manually or automatically.
 */
async function createAndEnqueueScan(
  repo: Repository,
  userId: string,
  triggeredBy: 'manual' | 'import'
): Promise<Scan> {
  const token = await getGithubAccessTokenForUser(userId);
  if (!token) {
    throw new ValidationError('No GitHub connection found — cannot resolve latest commit SHA');
  }

  const { Octokit } = await import('@octokit/rest');
  const octokit = new Octokit({ auth: token });
  let branchInfo: Awaited<ReturnType<typeof octokit.repos.getBranch>>;
  try {
    branchInfo = await octokit.repos.getBranch({
      owner: repo.owner,
      repo: repo.name,
      branch: repo.defaultBranch,
    });
  } catch (err) {
    // Never let a raw Octokit RequestError escape as an unhandled 500 —
    // translate GitHub's real HTTP status into our typed error hierarchy so
    // the frontend gets an actionable message instead of a generic
    // "Internal Server Error". A 401 here means the stored access token was
    // rejected by GitHub (e.g. it expired — see githubConnectionRepository's
    // auto-refresh path, which already tried and failed, or the user
    // revoked the app's access on github.com/settings/applications) and the
    // user must reconnect GitHub via GET /api/auth/github.
    const status = (err as { status?: number }).status;
    if (status === 401) {
      throw new AuthenticationError(
        'GitHub rejected the stored access token (401 Bad credentials). Your GitHub connection ' +
          'has expired or was revoked — reconnect GitHub via the Settings page and try again.'
      );
    }
    if (status === 404) {
      throw new ValidationError(
        `Branch "${repo.defaultBranch}" was not found on ${repo.owner}/${repo.name} — it may have ` +
          'been renamed or deleted on GitHub.'
      );
    }
    throw new UpstreamServiceError(
      'GitHub API',
      `Failed to resolve HEAD commit of ${repo.owner}/${repo.name}@${repo.defaultBranch}`,
      err
    );
  }

  const scan = await createScan({
    repositoryId: repo.id,
    triggeredBy,
    triggeredByUserId: userId,
    branch: repo.defaultBranch,
    commitSha: branchInfo.data.commit.sha,
  });

  await ingestionQueue.add(
    'ingest',
    {
      scanId: scan.id,
      repositoryId: repo.id,
      branch: repo.defaultBranch,
      commitSha: branchInfo.data.commit.sha,
    },
    // Idempotency: a given scan row should only ever be enqueued for
    // ingestion once. Keyed on the scan's own id (freshly generated above),
    // this protects against accidental double-submission (e.g. a retried
    // HTTP request) rather than against re-scanning the same commit, which
    // is legitimately allowed on demand.
    { jobId: `ingest-${scan.id}` }
  );

  await publishScanEvent('SCAN_STARTED', scan.id, repo.id, { triggeredBy });

  return scan;
}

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

    // Automatically kick off the full pipeline the moment a repository is
    // imported — the user should never have to press a separate "Scan"
    // button after import. This is best-effort: if scan creation fails for
    // any reason (e.g. the resolved branch has no commits yet, or GitHub is
    // briefly unavailable), the import itself still succeeds and the
    // repository shows up with zero scans; the user can always trigger a
    // scan manually afterwards via `POST /:id/scans`.
    let autoScan: Scan | null = null;
    try {
      autoScan = await createAndEnqueueScan(repo, req.user!.id, 'import');
    } catch (scanErr) {
      logger.error(
        { err: scanErr, repositoryId: repo.id },
        'Automatic scan-on-import failed to start — repository imported without an initial scan'
      );
    }

    const refreshed = await findRepositoryById(repo.id);
    res.status(201).json({ ...refreshed, autoScan });
  } catch (err) {
    next(err);
  }
});

repositoriesRouter.post('/:id/scans', async (req, res, next) => {
  try {
    const repo = await findRepositoryById(req.params.id);
    if (!repo) throw new NotFoundError('Repository');
    if (repo.ownerId !== req.user!.id) throw new AuthorizationError();

    const scan = await createAndEnqueueScan(repo, req.user!.id, 'manual');
    res.status(201).json(scan);
  } catch (err) {
    next(err);
  }
});

const autoRemediationSettingsSchema = z
  .object({
    autoRemediate: z.boolean().optional(),
    autoRemediateMinSeverity: z.enum(['critical', 'high', 'medium', 'low', 'info']).optional(),
    autoRemediateMinConfidence: z.number().min(0).max(1).optional(),
    maxAutoRemediationsPerScan: z.number().int().min(0).max(100).optional(),
    autoPrEnabled: z.boolean().optional(),
    maxAutoPrsPerScan: z.number().int().min(0).max(50).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one auto-remediation setting must be provided',
  });

// Auto-remediation configuration for a repository — controls the "sensible
// production-safe remediation strategy" gate that `embeddingService.ts`'s
// `maybeStartAutoRemediation` and `validationService.ts`'s auto-PR logic
// read from (see `pipelineOrchestrator.ts`). Never affects the manual
// per-finding remediate / per-patch validate triggers, which remain always
// available regardless of these settings.
repositoriesRouter.get('/:id/auto-remediation-settings', async (req, res, next) => {
  try {
    const repo = await findRepositoryById(req.params.id);
    if (!repo) throw new NotFoundError('Repository');
    if (repo.ownerId !== req.user!.id) throw new AuthorizationError();
    res.json(repo.autoRemediation);
  } catch (err) {
    next(err);
  }
});

repositoriesRouter.patch('/:id/auto-remediation-settings', async (req, res, next) => {
  try {
    const repo = await findRepositoryById(req.params.id);
    if (!repo) throw new NotFoundError('Repository');
    if (repo.ownerId !== req.user!.id) throw new AuthorizationError();

    const update = autoRemediationSettingsSchema.parse(req.body);
    const updated = await updateAutoRemediationSettings(repo.id, update);
    if (!updated) throw new NotFoundError('Repository');
    res.json(updated.autoRemediation);
  } catch (err) {
    next(err);
  }
});
