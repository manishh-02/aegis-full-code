import fsp from 'fs/promises';
import path from 'path';

import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { query } from '../db/pool.js';

/**
 * Sandbox disk cleanup — prevents `SANDBOX_WORKDIR` from growing without
 * bound as scans accumulate over the life of a running Aegis instance.
 *
 * Two independent things get written under `SANDBOX_WORKDIR` and both need
 * their own cleanup:
 *  1. `SANDBOX_WORKDIR/validations/<validationRunId>/` — a throwaway copy of
 *     the repo snapshot made to apply+build+test a single patch in
 *     isolation. This is ALREADY cleaned up synchronously in a `finally`
 *     block right after each validation run finishes
 *     (see `validationService.ts`), so it never needs a sweep.
 *  2. `SANDBOX_WORKDIR/scans/<scanId>/repo/` — the long-lived extracted
 *     snapshot ingestion produces for a scan. This one is deliberately NOT
 *     deleted immediately after the scan finishes, because ANALYSIS,
 *     EMBEDDING, and every VALIDATION run for that scan's findings all read
 *     from this exact path (`scan_stages.INGESTION.metadata.localSnapshotPath`)
 *     for as long as the scan (and any of its remediation/validation jobs)
 *     might still be in flight. Deleting it requires knowing the scan and
 *     everything downstream of it has reached a genuinely terminal state —
 *     that's what this sweep checks for.
 *
 * Strategy: periodically (`SANDBOX_CLEANUP_INTERVAL_MS`) scan the `scans`
 * table for rows that are:
 *   - in a terminal status (`completed`, `failed`, or `cancelled` — never
 *     `pending`/`running`, which could still be actively read by a worker)
 *   - AND finished more than `SANDBOX_SNAPSHOT_RETENTION_HOURS` hours ago
 *     (a grace window so a developer can still inspect a just-finished
 *     scan's on-disk snapshot, and so an in-flight retry of a downstream
 *     BullMQ job for that scan — which can legitimately fire minutes after
 *     the scan row itself was marked terminal — still finds its snapshot).
 * For each qualifying scan, delete its `SANDBOX_WORKDIR/scans/<scanId>/`
 * directory (which contains `repo/` and any raw downloaded tarball). This is
 * idempotent and safe to run repeatedly: a directory that's already gone
 * (either never created, or removed by a previous sweep) is silently
 * skipped via `force: true`.
 *
 * This never touches scans still in `pending`/`running` status, and never
 * touches the `validations/` subtree (that has its own lifecycle above).
 */

interface StaleScanRow {
  id: string;
}

async function findStaleScanIds(retentionHours: number): Promise<string[]> {
  const result = await query<StaleScanRow>(
    `SELECT id FROM scans
     WHERE status IN ('completed', 'failed', 'cancelled')
       AND finished_at IS NOT NULL
       AND finished_at < now() - ($1 || ' hours')::interval
     ORDER BY finished_at ASC
     LIMIT 200`,
    [retentionHours]
  );
  return result.rows.map((r) => r.id);
}

export async function runSandboxCleanupSweep(): Promise<{ scanned: number; removed: number }> {
  const retentionHours = config.SANDBOX_SNAPSHOT_RETENTION_HOURS;
  let staleScanIds: string[];
  try {
    staleScanIds = await findStaleScanIds(retentionHours);
  } catch (err) {
    logger.error({ err }, 'Sandbox cleanup sweep: failed to query stale scans');
    return { scanned: 0, removed: 0 };
  }

  let removed = 0;
  for (const scanId of staleScanIds) {
    const scanDir = path.join(config.SANDBOX_WORKDIR, 'scans', scanId);
    try {
      // `force: true` makes this a no-op (not an error) if the directory
      // was already removed by an earlier sweep or never existed (e.g. the
      // scan failed before ingestion ever extracted anything).
      await fsp.rm(scanDir, { recursive: true, force: true });
      removed += 1;
    } catch (err) {
      // A real, unexpected error (permissions, disk issue) — log and move
      // on to the next scan rather than letting one bad directory abort the
      // whole sweep.
      logger.warn({ err, scanId, scanDir }, 'Sandbox cleanup sweep: failed to remove scan snapshot directory');
    }
  }

  if (staleScanIds.length > 0) {
    logger.info(
      { scanned: staleScanIds.length, removed, retentionHours },
      'Sandbox cleanup sweep completed'
    );
  }

  return { scanned: staleScanIds.length, removed };
}

/**
 * Starts the periodic cleanup sweep on an interval timer. Returns a stop
 * function for graceful shutdown. Safe to call at most once per process —
 * intended to run in the background worker process (`worker.ts`), not the
 * API server, since it is pipeline housekeeping rather than a request path.
 */
export function startSandboxCleanupLoop(): { stop: () => void } {
  const intervalMs = config.SANDBOX_CLEANUP_INTERVAL_MS;

  const timer = setInterval(() => {
    runSandboxCleanupSweep().catch((err) => {
      logger.error({ err }, 'Unhandled error in sandbox cleanup sweep');
    });
  }, intervalMs);
  // Don't let this timer keep the process alive on its own if everything
  // else has already shut down.
  timer.unref?.();

  logger.info({ intervalMs, retentionHours: config.SANDBOX_SNAPSHOT_RETENTION_HOURS }, 'Sandbox cleanup loop started');

  // Run one sweep shortly after startup too, rather than waiting a full
  // interval for the first pass.
  setTimeout(() => {
    runSandboxCleanupSweep().catch((err) => {
      logger.error({ err }, 'Unhandled error in initial sandbox cleanup sweep');
    });
  }, 15_000).unref?.();

  return {
    stop: () => clearInterval(timer),
  };
}
