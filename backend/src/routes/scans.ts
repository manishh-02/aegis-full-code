import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { findScanById, listScans } from '../db/repositories/scanRepository.js';
import { findRepositoryById } from '../db/repositories/repositoryRepository.js';
import { AuthorizationError, NotFoundError } from '../utils/errors.js';

export const scansRouter = Router();
scansRouter.use(requireAuth);

/**
 * GET /api/scans?repositoryId=<uuid>
 * Lists scans, optionally filtered by repository. Only scans belonging to
 * repositories owned by the authenticated user are ever returned — when a
 * repositoryId filter is provided we verify ownership up front; when no
 * filter is provided we filter the full list down to the caller's own repos
 * to avoid ever leaking another user's scan history.
 */
scansRouter.get('/', async (req, res, next) => {
  try {
    const repositoryId =
      typeof req.query.repositoryId === 'string' ? req.query.repositoryId : undefined;

    if (repositoryId) {
      const repo = await findRepositoryById(repositoryId);
      if (!repo) throw new NotFoundError('Repository');
      if (repo.ownerId !== req.user!.id) throw new AuthorizationError();
      const scans = await listScans({ repositoryId });
      res.json(scans);
      return;
    }

    // No repository filter: fetch recent scans across the account's own
    // repositories only (small N in dev; acceptable N+1 for this scale).
    const { listRepositoriesForOwner } = await import('../db/repositories/repositoryRepository.js');
    const ownedRepos = await listRepositoriesForOwner(req.user!.id);
    const ownedIds = new Set(ownedRepos.map((r) => r.id));
    const allScans = await Promise.all(ownedRepos.map((r) => listScans({ repositoryId: r.id, limit: 20 })));
    const merged = allScans
      .flat()
      .filter((s) => ownedIds.has(s.repositoryId))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 50);
    res.json(merged);
  } catch (err) {
    next(err);
  }
});

scansRouter.get('/:id', async (req, res, next) => {
  try {
    const scan = await findScanById(req.params.id);
    if (!scan) throw new NotFoundError('Scan');
    const repo = await findRepositoryById(scan.repositoryId);
    if (!repo || repo.ownerId !== req.user!.id) throw new AuthorizationError();
    res.json(scan);
  } catch (err) {
    next(err);
  }
});
