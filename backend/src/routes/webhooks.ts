import crypto from 'crypto';
import { Router, type Request } from 'express';
import { config, isGithubWebhookConfigured } from '../config/env.js';
import { IntegrationNotConfiguredError, ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { listRepositoriesByGithubId } from '../db/repositories/repositoryRepository.js';
import { createScan } from '../db/repositories/scanRepository.js';
import { ingestionQueue } from '../queues/definitions.js';
import { publishScanEvent } from '../ws/scanEventBus.js';

export const webhooksRouter = Router();

type RequestWithRawBody = Request & { rawBody?: Buffer };

/**
 * Verifies the `X-Hub-Signature-256` header GitHub sends with every
 * webhook delivery against the raw request body, using the configured
 * `GITHUB_WEBHOOK_SECRET`. Uses `crypto.timingSafeEqual` (not `===`) to
 * avoid a timing side-channel on the comparison. Never throws for a missing
 * signature — returns `false` so the caller can respond with a clean 401
 * instead of a stack trace.
 *
 * IMPORTANT: this compares against `req.rawBody` (the exact bytes GitHub
 * signed), not `JSON.stringify(req.body)` — the latter is not guaranteed to
 * byte-for-byte match the original payload (key order, whitespace, unicode
 * escaping can all differ) and would make the signature check unreliable.
 */
export function verifyGithubSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined): boolean {
  if (!rawBody || !signatureHeader) return false;
  const expected =
    'sha256=' + crypto.createHmac('sha256', config.GITHUB_WEBHOOK_SECRET).update(rawBody).digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf-8');
  const actualBuf = Buffer.from(signatureHeader, 'utf-8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

interface GithubPushPayload {
  ref: string;
  after: string;
  repository: {
    id: number;
    full_name: string;
    default_branch: string;
  };
  head_commit: { id: string; message?: string } | null;
  deleted?: boolean;
}

/**
 * GitHub webhook receiver. This is the entry point that lets the pipeline
 * trigger itself autonomously on `git push` instead of relying solely on the
 * manual "scan now" button in `POST /api/repositories/:id/scans`.
 *
 * Requires `GITHUB_WEBHOOK_SECRET` to be configured — returns a structured
 * 503 `IntegrationNotConfiguredError` if it is not, exactly like every other
 * optional-integration-gated route in this codebase. This is intentional:
 * an unauthenticated public endpoint with no way to verify who is calling it
 * must never be left open "just in case" — it either verifies signatures for
 * real, or it refuses to process anything.
 */
webhooksRouter.post('/github', async (req, res, next) => {
  try {
    if (!isGithubWebhookConfigured()) {
      throw new IntegrationNotConfiguredError('GitHub webhooks', ['GITHUB_WEBHOOK_SECRET']);
    }

    const signature = req.header('x-hub-signature-256');
    const rawBody = (req as RequestWithRawBody).rawBody;
    if (!verifyGithubSignature(rawBody, signature)) {
      logger.warn({ hasSignatureHeader: Boolean(signature) }, 'Rejected GitHub webhook: invalid signature');
      throw new ValidationError('Invalid webhook signature');
    }

    const event = req.header('x-github-event');
    const deliveryId = req.header('x-github-delivery');

    // GitHub sends a `ping` event immediately after a webhook is created to
    // verify the endpoint is reachable — acknowledge it without doing
    // anything else.
    if (event === 'ping') {
      logger.info({ deliveryId }, 'GitHub webhook ping received');
      res.status(200).json({ received: true, event: 'ping' });
      return;
    }

    if (event !== 'push') {
      // We only act on `push` right now (branches/commits triggering a
      // scan). Other subscribed event types (e.g. `pull_request`) are
      // acknowledged but intentionally not processed yet — this keeps the
      // endpoint honest about what it actually does versus fabricating a
      // reaction to events we don't handle.
      logger.info({ deliveryId, event }, 'GitHub webhook event acknowledged but not processed');
      res.status(202).json({ received: true, event, processed: false });
      return;
    }

    const payload = req.body as GithubPushPayload;
    if (!payload?.repository?.id || !payload.after) {
      throw new ValidationError('Malformed push event payload — missing repository.id or after SHA');
    }

    // A branch/tag deletion push has `after` set to the all-zero SHA and
    // `deleted: true` — nothing to scan.
    if (payload.deleted || /^0+$/.test(payload.after)) {
      res.status(202).json({ received: true, event, processed: false, reason: 'branch_or_tag_deleted' });
      return;
    }

    const branch = payload.ref.replace(/^refs\/heads\//, '');
    const matches = await listRepositoriesByGithubId(payload.repository.id);

    if (matches.length === 0) {
      // Not an error — GitHub will happily deliver webhooks for a repo that
      // was later removed from Aegis, or that another Aegis user imported
      // and then deleted. Acknowledge so GitHub doesn't retry forever.
      logger.info(
        { deliveryId, githubRepoId: payload.repository.id, fullName: payload.repository.full_name },
        'GitHub webhook push event for a repository not tracked by any Aegis account'
      );
      res.status(202).json({ received: true, event, processed: false, reason: 'repository_not_tracked' });
      return;
    }

    const scans = [];
    for (const repo of matches) {
      // Only auto-scan pushes to the repository's configured default
      // branch — pushes to feature branches don't trigger the autonomous
      // pipeline (manual "scan now" still works for any branch).
      if (branch !== repo.defaultBranch) continue;

      const scan = await createScan({
        repositoryId: repo.id,
        triggeredBy: 'webhook',
        branch,
        commitSha: payload.after,
      });
      await ingestionQueue.add(
        'ingest',
        {
          scanId: scan.id,
          repositoryId: repo.id,
          branch,
          commitSha: payload.after,
        },
        // Idempotency: GitHub retries webhook deliveries on timeout/5xx —
        // if this handler is re-invoked for the same delivery after the
        // scan row was already created, `scan.id` would differ (new row),
        // so this key is really about protecting against any accidental
        // double-`ingestionQueue.add` call for the same scan row within a
        // single handler execution, matching the pattern used everywhere
        // else jobs are enqueued in this codebase.
        { jobId: `ingest-${scan.id}` }
      );
      await publishScanEvent('SCAN_STARTED', scan.id, repo.id, {
        triggeredBy: 'webhook',
        commitMessage: payload.head_commit?.message ?? null,
      });
      scans.push({ scanId: scan.id, repositoryId: repo.id });
    }

    logger.info(
      { deliveryId, githubRepoId: payload.repository.id, branch, scansTriggered: scans.length },
      'GitHub webhook push event processed'
    );
    res.status(202).json({ received: true, event, processed: true, scans });
  } catch (err) {
    next(err);
  }
});
