import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { findPatchById } from '../db/repositories/patchRepository.js';
import { findFindingById, updateFindingStatus } from '../db/repositories/findingRepository.js';
import { findRepositoryById } from '../db/repositories/repositoryRepository.js';
import { listValidationRunsForPatch } from '../db/repositories/validationRunRepository.js';
import { AuthorizationError, NotFoundError } from '../utils/errors.js';
import { validationQueue } from '../queues/definitions.js';
import { publishScanEvent } from '../ws/scanEventBus.js';

export const patchesRouter = Router();
patchesRouter.use(requireAuth);

async function authorizePatchAccess(patchId: string, userId: string) {
  const patch = await findPatchById(patchId);
  if (!patch) throw new NotFoundError('Patch');
  const finding = await findFindingById(patch.findingId);
  if (!finding) throw new NotFoundError('Finding');
  const repo = await findRepositoryById(finding.repositoryId);
  if (!repo || repo.ownerId !== userId) throw new AuthorizationError();
  return { patch, finding };
}

/**
 * GET /api/patches/:id
 * Returns the patch plus its validation-run history, ownership-scoped via
 * the patch's finding -> repository chain (same pattern as /api/findings).
 */
patchesRouter.get('/:id', async (req, res, next) => {
  try {
    const { patch } = await authorizePatchAccess(req.params.id, req.user!.id);
    const validationRuns = await listValidationRunsForPatch(patch.id);
    res.json({ ...patch, validationRuns });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/patches/:id/validate
 * Explicitly kicks off the validation-sandbox pipeline for a generated
 * patch (status must be 'pending' or a previous 'failed' attempt — this is
 * a developer-triggered action, not automatic, matching how
 * /api/findings/:id/remediate works for the AI-remediation stage).
 */
patchesRouter.post('/:id/validate', async (req, res, next) => {
  try {
    const { patch, finding } = await authorizePatchAccess(req.params.id, req.user!.id);

    await updateFindingStatus(finding.id, 'validating');
    await validationQueue.add('validate', { patchId: patch.id });
    await publishScanEvent('VALIDATION_STARTED', finding.scanId, finding.repositoryId, {
      findingId: finding.id,
      patchId: patch.id,
    });

    const updated = await findPatchById(patch.id);
    res.status(202).json(updated);
  } catch (err) {
    next(err);
  }
});
