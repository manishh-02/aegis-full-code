import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  findFindingById,
  listFindings,
  updateFindingStatus,
} from '../db/repositories/findingRepository.js';
import { findRepositoryById, listRepositoriesForOwner } from '../db/repositories/repositoryRepository.js';
import { AuthorizationError, IntegrationNotConfiguredError, NotFoundError } from '../utils/errors.js';
import { isOpenAiConfigured } from '../config/env.js';
import { aiRemediationQueue } from '../queues/definitions.js';
import { publishScanEvent } from '../ws/scanEventBus.js';

export const findingsRouter = Router();
findingsRouter.use(requireAuth);

/**
 * GET /api/findings?repositoryId=&scanId=&severity=
 * Ownership is enforced the same way as /api/scans: if a repositoryId is
 * given we verify the caller owns it; otherwise results are scoped to the
 * caller's own repositories.
 */
findingsRouter.get('/', async (req, res, next) => {
  try {
    const repositoryId =
      typeof req.query.repositoryId === 'string' ? req.query.repositoryId : undefined;
    const scanId = typeof req.query.scanId === 'string' ? req.query.scanId : undefined;
    const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;

    if (repositoryId) {
      const repo = await findRepositoryById(repositoryId);
      if (!repo) throw new NotFoundError('Repository');
      if (repo.ownerId !== req.user!.id) throw new AuthorizationError();
      const findings = await listFindings({ repositoryId, scanId, severity });
      res.json(findings);
      return;
    }

    const ownedRepos = await listRepositoriesForOwner(req.user!.id);
    const ownedIds = new Set(ownedRepos.map((r) => r.id));
    const allFindings = await Promise.all(
      ownedRepos.map((r) => listFindings({ repositoryId: r.id, scanId, severity, limit: 100 }))
    );
    const merged = allFindings
      .flat()
      .filter((f) => ownedIds.has(f.repositoryId))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 200);
    res.json(merged);
  } catch (err) {
    next(err);
  }
});

findingsRouter.get('/:id', async (req, res, next) => {
  try {
    const finding = await findFindingById(req.params.id);
    if (!finding) throw new NotFoundError('Finding');
    const repo = await findRepositoryById(finding.repositoryId);
    if (!repo || repo.ownerId !== req.user!.id) throw new AuthorizationError();
    res.json(finding);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/findings/:id/remediate
 * Kicks off the AI remediation pipeline for a single finding. Requires
 * OPENAI_API_KEY to be configured — otherwise returns a clean 503 rather
 * than enqueueing a job that would fail deep in a background worker with no
 * clear signal to the user.
 */
findingsRouter.post('/:id/remediate', async (req, res, next) => {
  try {
    if (!isOpenAiConfigured()) {
      throw new IntegrationNotConfiguredError('OpenAI / GenAI remediation', ['OPENAI_API_KEY']);
    }

    const finding = await findFindingById(req.params.id);
    if (!finding) throw new NotFoundError('Finding');
    const repo = await findRepositoryById(finding.repositoryId);
    if (!repo || repo.ownerId !== req.user!.id) throw new AuthorizationError();

    await updateFindingStatus(finding.id, 'ai_investigating');
    await aiRemediationQueue.add('remediate', { findingId: finding.id });
    await publishScanEvent('AI_STARTED', finding.scanId, finding.repositoryId, {
      findingId: finding.id,
    });

    const updated = await findFindingById(finding.id);
    res.status(202).json(updated);
  } catch (err) {
    next(err);
  }
});
