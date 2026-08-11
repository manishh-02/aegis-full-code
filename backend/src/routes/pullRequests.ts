import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { listPullRequests } from '../db/repositories/pullRequestRepository.js';
import { findRepositoryById, listRepositoriesForOwner } from '../db/repositories/repositoryRepository.js';
import { AuthorizationError, NotFoundError } from '../utils/errors.js';

export const pullRequestsRouter = Router();
pullRequestsRouter.use(requireAuth);

/**
 * GET /api/pull-requests?repositoryId=<uuid>
 * Same ownership-scoping pattern as /api/scans and /api/findings.
 */
pullRequestsRouter.get('/', async (req, res, next) => {
  try {
    const repositoryId =
      typeof req.query.repositoryId === 'string' ? req.query.repositoryId : undefined;

    if (repositoryId) {
      const repo = await findRepositoryById(repositoryId);
      if (!repo) throw new NotFoundError('Repository');
      if (repo.ownerId !== req.user!.id) throw new AuthorizationError();
      const prs = await listPullRequests({ repositoryId });
      res.json(prs);
      return;
    }

    const ownedRepos = await listRepositoriesForOwner(req.user!.id);
    const ownedIds = new Set(ownedRepos.map((r) => r.id));
    const allPrs = await Promise.all(
      ownedRepos.map((r) => listPullRequests({ repositoryId: r.id, limit: 50 }))
    );
    const merged = allPrs
      .flat()
      .filter((pr) => ownedIds.has(pr.repositoryId))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 100);
    res.json(merged);
  } catch (err) {
    next(err);
  }
});
