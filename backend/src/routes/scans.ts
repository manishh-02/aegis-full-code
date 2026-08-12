import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { findScanById, listScans } from '../db/repositories/scanRepository.js';
import { findRepositoryById } from '../db/repositories/repositoryRepository.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import { getPresignedDownloadUrl } from '../services/s3Service.js';
import { config } from '../config/env.js';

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

/**
 * GET /api/scans/:id/snapshot-url
 * Returns a short-lived (config.AWS_PRESIGNED_URL_TTL_SECONDS) pre-signed S3
 * GET URL for this scan's archived repository snapshot tarball, so an
 * authenticated, ownership-verified caller can download the exact source
 * tree a scan analyzed without exposing AWS credentials to the frontend or
 * proxying the (potentially large) archive through this Node process.
 *
 * Real failure modes, never faked:
 *  - 404 if the scan has no `s3SnapshotKey` (AWS S3 was not configured at
 *    ingestion time, or the upload failed and fell back to local-disk-only
 *    — see `ingestionService.ts`).
 *  - 503 `IntegrationNotConfiguredError` if AWS S3 is not configured *right
 *    now* even though a key was somehow recorded (defensive; should not
 *    normally happen since the key is only ever written after a real
 *    successful upload).
 */
scansRouter.get('/:id/snapshot-url', async (req, res, next) => {
  try {
    const scan = await findScanById(req.params.id);
    if (!scan) throw new NotFoundError('Scan');
    const repo = await findRepositoryById(scan.repositoryId);
    if (!repo || repo.ownerId !== req.user!.id) throw new AuthorizationError();

    if (!scan.s3SnapshotKey) {
      throw new ValidationError(
        'This scan has no archived S3 snapshot (AWS S3 was not configured when it ran, or upload failed and it fell back to local-disk-only storage).'
      );
    }

    const url = await getPresignedDownloadUrl(scan.s3SnapshotKey);
    res.json({ url, key: scan.s3SnapshotKey, expiresInSeconds: config.AWS_PRESIGNED_URL_TTL_SECONDS });
  } catch (err) {
    next(err);
  }
});
