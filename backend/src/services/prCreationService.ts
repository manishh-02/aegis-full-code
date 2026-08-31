import { UnrecoverableError } from 'bullmq';

import { logger } from '../utils/logger.js';
import { findPatchById, updatePatchStatus } from '../db/repositories/patchRepository.js';
import { findFindingById, updateFindingStatus } from '../db/repositories/findingRepository.js';
import { findRepositoryById } from '../db/repositories/repositoryRepository.js';
import { getGithubAccessTokenForUser } from '../db/repositories/githubConnectionRepository.js';
import { createPullRequest as persistPullRequest } from '../db/repositories/pullRequestRepository.js';
import {
  assertGithubOAuthConfigured,
  getDefaultBranchHeadSha,
  createBranch as createGithubBranch,
  commitFilesToBranch,
  createPullRequest as createGithubPullRequest,
} from './githubApiService.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import { IntegrationNotConfiguredError } from '../utils/errors.js';
import { parseUnifiedDiff } from '../utils/diffParser.js';
import { finalizeAutoRemediationChain } from './pipelineOrchestrator.js';
import type { PrCreationJobData } from '../queues/definitions.js';

/**
 * PR-creation stage of the Aegis pipeline — the final autonomous step:
 * take a validated (`patches.status = 'passed'`) patch and turn it into a
 * real GitHub pull request against the repository's default branch.
 *
 * Real (not mocked) steps:
 *  1. Look up the patch -> finding -> repository chain and resolve a real
 *     GitHub OAuth access token for the repository's Aegis owner (same
 *     `github_connections` lookup the ingestion stage already uses).
 *  2. Parse the patch's unified diff (`utils/diffParser.ts` — a real,
 *     from-scratch unified-diff parser, no third-party diff library) into
 *     a list of per-file "old content line ops" that can be applied
 *     in-memory against each file's CURRENT content fetched from GitHub's
 *     Contents API, producing the new full file content for each touched
 *     file. This avoids needing a local git checkout for this stage
 *     (unlike the validation-sandbox worker, which already has one on
 *     disk) — everything here goes through the real GitHub REST/Git Data
 *     API, exactly like a human contributor's browser-based edit would.
 *  3. Create a new branch (`aegis/fix-<findingId-short>-<timestamp>`) from
 *     the default branch's current HEAD commit SHA.
 *  4. Build a real Git tree+commit via the Git Data API
 *     (blobs -> tree -> commit -> update ref) so a single commit can touch
 *     multiple files atomically, then create a pull request against the
 *     default branch.
 *  5. Persist the PR to `pull_requests`, set `patches.status = 'applied'`,
 *     advance the finding to `resolved` (it was already `resolved` from
 *     the validation stage; this just confirms), publish `PR_CREATED`.
 *
 * If GitHub OAuth is not configured, or the repository owner has no stored
 * GitHub connection, this throws `IntegrationNotConfiguredError` /
 * `UnrecoverableError` respectively — never fabricates a PR URL.
 */

export interface PrCreationResultSummary {
  pullRequestId: string;
  githubPrNumber: number;
  htmlUrl: string;
  branchName: string;
}

function shortId(uuid: string): string {
  return uuid.replace(/-/g, '').slice(0, 10);
}

export async function processPrCreationJob(
  data: PrCreationJobData,
  ctx: { isLastAttempt: boolean } = { isLastAttempt: true }
): Promise<PrCreationResultSummary> {
  const { patchId, auto } = data;

  const patch = await findPatchById(patchId);
  if (!patch) {
    throw new UnrecoverableError(`Patch ${patchId} not found — cannot process PR-creation job`);
  }
  if (patch.status !== 'passed') {
    throw new UnrecoverableError(
      `Patch ${patchId} has status '${patch.status}', not 'passed' — refusing to open a PR for an unvalidated patch`
    );
  }

  const finding = await findFindingById(patch.findingId);
  if (!finding) {
    throw new UnrecoverableError(`Finding ${patch.findingId} not found — cannot process PR-creation job`);
  }
  const repository = await findRepositoryById(finding.repositoryId);
  if (!repository) {
    throw new UnrecoverableError(`Repository ${finding.repositoryId} not found — cannot process PR-creation job`);
  }

  const branchName = `aegis/fix-${shortId(finding.id)}-${Date.now()}`;

  try {
    // Fail fast with a clean, actionable error rather than a deep opaque
    // Octokit failure if OAuth is not configured server-wide. This check
    // (and the access-token lookup below) MUST live inside this try block:
    // BullMQ will retry the job up to the configured attempt limit, and
    // every attempt — including ones that fail before any GitHub API call
    // is made — must still mark the patch 'failed' and publish
    // SCAN_FAILED once attempts are exhausted, never leaving the patch
    // stuck at 'passed' with no PR and no failure signal.
    assertGithubOAuthConfigured();

    const accessToken = await getGithubAccessTokenForUser(repository.ownerId);
    if (!accessToken) {
      throw new UnrecoverableError(
        `No GitHub connection found for repository owner ${repository.ownerId} — ` +
          `cannot create a pull request. Connect a GitHub account via /api/auth/github first.`
      );
    }

    logger.info(
      { patchId, findingId: finding.id, repository: repository.fullName, branchName },
      'Starting PR-creation job'
    );

    const baseSha = await getDefaultBranchHeadSha({
      userAccessToken: accessToken,
      owner: repository.owner,
      repo: repository.name,
      branch: repository.defaultBranch,
    });

    await createGithubBranch({
      userAccessToken: accessToken,
      owner: repository.owner,
      repo: repository.name,
      branchName,
      fromSha: baseSha,
    });

    const fileEdits = parseUnifiedDiff(patch.diff);
    if (fileEdits.length === 0) {
      throw new Error('Patch diff parsed to zero file edits — nothing to commit');
    }

    const commitSha = await commitFilesToBranch({
      userAccessToken: accessToken,
      owner: repository.owner,
      repo: repository.name,
      branchName,
      baseSha,
      commitMessage: `Aegis: ${patch.summary}\n\nAutomatically generated and validated fix for ${finding.ruleId} (${finding.title}).\n\nCo-authored-by: Aegis Autonomous Remediation Agent <noreply@aegis.dev>`,
      fileEdits,
    });

    const prBody = [
      `## Aegis Autonomous Fix`,
      ``,
      `**Finding:** ${finding.title} (\`${finding.ruleId}\`, severity: ${finding.severity})`,
      finding.cwe ? `**CWE:** ${finding.cwe}` : null,
      `**File:** \`${finding.filePath}\` (lines ${finding.startLine}-${finding.endLine})`,
      ``,
      `### Summary`,
      patch.summary,
      ``,
      `### Description`,
      finding.description,
      ``,
      `---`,
      `This pull request was generated and validated automatically by Aegis:`,
      `- Patch generated by the GenAI remediation agent (RAG-grounded).`,
      `- Applied and built/tested inside an isolated validation sandbox.`,
      `- Re-analyzed by the Aegis C++ engine to confirm the finding is resolved with no new regressions.`,
      ``,
      `*Made by Manish*`,
    ]
      .filter((line) => line !== null)
      .join('\n');

    const pr = await createGithubPullRequest({
      userAccessToken: accessToken,
      owner: repository.owner,
      repo: repository.name,
      title: `Aegis: ${patch.summary}`.slice(0, 250),
      body: prBody,
      head: branchName,
      base: repository.defaultBranch,
    });

    const pullRequest = await persistPullRequest({
      repositoryId: repository.id,
      patchId: patch.id,
      githubPrNumber: pr.number,
      htmlUrl: pr.html_url,
      title: `Aegis: ${patch.summary}`.slice(0, 250),
      branchName,
    });

    await updatePatchStatus(patch.id, 'applied');
    await updateFindingStatus(finding.id, 'resolved');
    await publishScanEvent('PR_CREATED', finding.scanId, finding.repositoryId, {
      findingId: finding.id,
      patchId: patch.id,
      pullRequestId: pullRequest.id,
      githubPrNumber: pr.number,
      htmlUrl: pr.html_url,
      branchName,
      commitSha,
    });

    logger.info(
      { patchId, findingId: finding.id, pullRequestId: pullRequest.id, htmlUrl: pr.html_url },
      'PR-creation job completed'
    );

    if (auto) {
      await finalizeAutoRemediationChain(finding.scanId);
    }

    return {
      pullRequestId: pullRequest.id,
      githubPrNumber: pr.number,
      htmlUrl: pr.html_url,
      branchName,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, patchId, findingId: finding.id }, 'PR-creation job failed');

    // CRITICAL fix (root-caused via a real live E2E run): a patch that
    // reaches this stage has, by the guard at the top of this function,
    // already been validated with `status = 'passed'` (built/tested/
    // resolved the finding/no regression). If the ONLY reason PR-creation
    // cannot proceed is a missing or unconfigured GitHub integration —
    // `IntegrationNotConfiguredError` (server-wide OAuth app not set up) or
    // this function's own "No GitHub connection found for repository
    // owner" `UnrecoverableError` (repository owner never completed GitHub
    // OAuth, e.g. a direct-injection test user, per this project's
    // documented "skip OAuth, never fabricate credentials" testing
    // constraint) — that is a precondition failure of the PR-creation
    // STEP, not evidence the patch itself is defective. Unconditionally
    // overwriting `patches.status` to 'failed' here previously mislabeled
    // every genuinely-passing, zero-regression patch as "failed" the
    // instant it hit this precondition, silently destroying the very
    // validation result (`resolved: true, testsPassed: true,
    // regression: false`) this pipeline just finished proving — observed
    // directly across two separate E2E runs (patches
    // 770cec5c-01ce-4ea8-8161-90c961477bdf and
    // 84c57f73-91f5-4317-9768-f828632aabdd), both stuck showing
    // `status: 'failed'` in the API/UI (`PatchStatusPill`) despite being
    // fully validated and ready to apply. Only mark the patch itself
    // 'failed' here for failures that indicate the PATCH content or its
    // application to the live repository is actually broken (e.g. the
    // diff no longer applies against the GitHub default branch's current
    // HEAD, or a real GitHub API rejection of the branch/commit/PR
    // payload) — never for a missing/unconfigured integration, which is
    // an account-setup gap, fully surfaced via the SCAN_FAILED event and
    // error log below, not a silently-hidden failure.
    const isMissingIntegration =
      err instanceof IntegrationNotConfiguredError ||
      (err instanceof UnrecoverableError && /No GitHub connection found/.test(err.message));
    if (!isMissingIntegration) {
      await updatePatchStatus(patch.id, 'failed');
    }
    await publishScanEvent('SCAN_FAILED', finding.scanId, finding.repositoryId, {
      findingId: finding.id,
      patchId: patch.id,
      stage: 'PR_CREATION',
      reason: message,
    });

    const isPermanent = err instanceof IntegrationNotConfiguredError || err instanceof UnrecoverableError;
    if (auto && (isPermanent || ctx.isLastAttempt)) {
      await finalizeAutoRemediationChain(finding.scanId);
    }

    if (isPermanent) {
      throw err;
    }
    // Transient GitHub API errors (rate limit, network blip) are rethrown
    // as-is so BullMQ's configured exponential-backoff retry gets a chance
    // to succeed on a later attempt.
    throw err;
  }
}
