import { logger } from '../utils/logger.js';
import { listFindings } from '../db/repositories/findingRepository.js';
import {
  findScanById,
  incrementScanAutoRemediationCompleted,
  setScanAutoRemediationTotal,
  tryReserveAutoPrSlot,
  updateScanStatus,
  upsertScanStage,
} from '../db/repositories/scanRepository.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import type { AutoRemediationSettings, Finding, FindingSeverity } from '../types/domain.js';

/**
 * Automatic-remediation orchestration shared by embeddingService,
 * remediationService, validationService and prCreationService.
 *
 * This is the concrete "sensible production-quality remediation strategy"
 * the pipeline uses instead of blindly generating an AI fix (and possibly a
 * GitHub PR) for every single finding in a scan:
 *
 *   1. Only findings at/above a configurable minimum severity AND at/above a
 *      configurable minimum static-analysis confidence are ever candidates
 *      for automatic remediation (repositories.auto_remediate_min_severity /
 *      auto_remediate_min_confidence).
 *   2. The number of findings a single scan is allowed to auto-remediate is
 *      hard-capped (repositories.max_auto_remediations_per_scan) — the
 *      highest-severity, highest-confidence findings are chosen first.
 *   3. The number of pull requests a single scan's automatic pipeline is
 *      allowed to open is separately hard-capped
 *      (repositories.max_auto_prs_per_scan), reserved atomically
 *      (`tryReserveAutoPrSlot`) so concurrently-finishing validations can
 *      never race past the cap.
 *   4. Automatic PR creation itself can be turned off entirely
 *      (repositories.auto_pr_enabled) while still letting auto-remediation
 *      generate and validate patches — a human then reviews validated
 *      patches and can trigger PR creation through a future manual
 *      endpoint (documented as a known follow-up in README).
 *   5. A scan is never reported `completed` while any of these automatically
 *      -kicked-off finding chains (remediate -> validate -> maybe PR) is
 *      still in flight. `scans.auto_remediation_total` /
 *      `auto_remediation_completed` track exactly how many chains were
 *      committed to and how many have reached a terminal outcome; the scan
 *      is only marked `completed` once every chain has finished (or
 *      immediately, if zero findings qualified / auto-remediation is off).
 *
 * None of this affects manual, developer-initiated actions: `POST
 * /api/findings/:id/remediate` and `POST /api/patches/:id/validate` remain
 * available and unrestricted regardless of these settings — the caps and
 * filters here apply ONLY to findings the pipeline itself decides to
 * remediate automatically at the end of the EMBEDDING stage.
 */

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

/**
 * Selects which findings from a just-completed scan qualify for automatic
 * remediation, honoring the repository's configured severity/confidence
 * thresholds and the per-scan cap. Highest severity + highest confidence
 * findings are preferred when the cap forces a choice.
 */
export function selectFindingsForAutoRemediation(
  findings: Finding[],
  settings: AutoRemediationSettings
): Finding[] {
  if (!settings.autoRemediate || settings.maxAutoRemediationsPerScan <= 0) {
    return [];
  }
  const minRank = SEVERITY_RANK[settings.autoRemediateMinSeverity];
  const qualifying = findings.filter(
    (f) =>
      f.status === 'open' &&
      SEVERITY_RANK[f.severity] <= minRank &&
      f.confidence >= settings.autoRemediateMinConfidence
  );
  qualifying.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (rankDiff !== 0) return rankDiff;
    return b.confidence - a.confidence;
  });
  return qualifying.slice(0, settings.maxAutoRemediationsPerScan);
}

/**
 * Marks the AI_REMEDIATION / VALIDATION / PR_CREATION / COMPLETED stages
 * (and the overall scan) `completed` immediately, with an honest message
 * explaining why the automatic pipeline did not run further — used when
 * auto-remediation is disabled for the repository or no finding in this
 * scan qualified. This is the direct replacement for the old unconditional
 * "mark completed right after embedding" behavior.
 */
export async function finalizeScanWithNoAutoRemediation(
  scanId: string,
  repositoryId: string,
  reason: string
): Promise<void> {
  await setScanAutoRemediationTotal(scanId, 0);
  for (const stage of ['AI_REMEDIATION', 'VALIDATION', 'PR_CREATION'] as const) {
    await upsertScanStage(scanId, stage, {
      status: 'completed',
      progress: 100,
      message: reason,
      started: true,
      finished: true,
    });
  }
  await upsertScanStage(scanId, 'COMPLETED', {
    status: 'completed',
    progress: 100,
    started: true,
    finished: true,
  });
  await updateScanStatus(scanId, 'completed', { finished: true });
  await publishScanEvent('SCAN_COMPLETED', scanId, repositoryId, { autoRemediation: false, reason });
  logger.info({ scanId, reason }, 'Scan completed with no automatic remediation');
}

/**
 * Kicks off the automatic-remediation phase for a set of already-selected
 * findings: records the commitment (`auto_remediation_total`) BEFORE
 * enqueueing a single job, so `finalizeAutoRemediationChain` below always has
 * a correct total to compare against no matter how fast the first job
 * completes.
 */
export async function beginAutoRemediation(
  scanId: string,
  repositoryId: string,
  selected: Finding[]
): Promise<void> {
  await setScanAutoRemediationTotal(scanId, selected.length);
  await upsertScanStage(scanId, 'AI_REMEDIATION', {
    status: 'running',
    progress: 0,
    started: true,
    message: `Automatically remediating ${selected.length} qualifying finding(s)`,
  });
  await upsertScanStage(scanId, 'VALIDATION', { status: 'pending', progress: 0 });
  await upsertScanStage(scanId, 'PR_CREATION', { status: 'pending', progress: 0 });
  await publishScanEvent('AI_STARTED', scanId, repositoryId, {
    auto: true,
    findingIds: selected.map((f) => f.id),
    count: selected.length,
  });
  logger.info(
    { scanId, repositoryId, count: selected.length, findingIds: selected.map((f) => f.id) },
    'Automatic remediation phase started'
  );
}

/**
 * Called whenever one automatically-triggered finding's remediate -> validate
 * -> (maybe PR) chain reaches ANY terminal outcome (no patch produced,
 * remediation failed, validation failed, validation passed but PR creation
 * was skipped/disabled/capped, PR created successfully, or PR creation
 * failed). Atomically increments the scan's completed-chain counter and,
 * only on the specific call that brings the counter up to the recorded
 * total, marks the whole scan `completed`. Safe to call concurrently from
 * multiple workers processing different findings' chains at the same time.
 */
export async function finalizeAutoRemediationChain(scanId: string): Promise<void> {
  const updated = await incrementScanAutoRemediationCompleted(scanId);
  if (!updated) {
    logger.warn({ scanId }, 'finalizeAutoRemediationChain: scan not found');
    return;
  }
  logger.info(
    {
      scanId,
      completed: updated.autoRemediationCompleted,
      total: updated.autoRemediationTotal,
    },
    'Automatic remediation chain reached a terminal outcome'
  );
  if (updated.autoRemediationTotal > 0 && updated.autoRemediationCompleted >= updated.autoRemediationTotal) {
    await upsertScanStage(scanId, 'AI_REMEDIATION', { status: 'completed', progress: 100, finished: true });
    await upsertScanStage(scanId, 'VALIDATION', { status: 'completed', progress: 100, finished: true });
    await upsertScanStage(scanId, 'PR_CREATION', { status: 'completed', progress: 100, finished: true });
    await upsertScanStage(scanId, 'COMPLETED', { status: 'completed', progress: 100, started: true, finished: true });
    await updateScanStatus(scanId, 'completed', { finished: true });
    await publishScanEvent('SCAN_COMPLETED', scanId, updated.repositoryId, {
      autoRemediation: true,
      autoRemediationTotal: updated.autoRemediationTotal,
      autoPrCount: updated.autoPrCount,
    });
    logger.info(
      { scanId, autoRemediationTotal: updated.autoRemediationTotal, autoPrCount: updated.autoPrCount },
      'All automatic remediation chains complete — scan marked completed'
    );
  }
}

/**
 * Atomically reserves one of the repository's `max_auto_prs_per_scan` slots
 * for this scan. Returns `false` (no slot reserved, caller must skip PR
 * creation and finalize the chain another way) once the cap has been
 * reached — this is what actually enforces "don't open dozens of PRs" when
 * several validations for the same scan pass at roughly the same time.
 */
export async function reserveAutoPrSlot(scanId: string, maxAutoPrsPerScan: number): Promise<boolean> {
  return tryReserveAutoPrSlot(scanId, maxAutoPrsPerScan);
}

export async function getScanRepositoryId(scanId: string): Promise<string | null> {
  const scan = await findScanById(scanId);
  return scan?.repositoryId ?? null;
}

export { listFindings };
