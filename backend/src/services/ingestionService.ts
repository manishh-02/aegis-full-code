import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import * as tar from 'tar';
import { UnrecoverableError } from 'bullmq';

import { config, isAwsS3Configured } from '../config/env.js';
import { logger } from '../utils/logger.js';
import {
  findScanById,
  updateScanStatus,
  updateScanS3SnapshotKey,
  upsertScanStage,
} from '../db/repositories/scanRepository.js';
import { findRepositoryById, updateRepositoryStats } from '../db/repositories/repositoryRepository.js';
import { getGithubAccessTokenForUser } from '../db/repositories/githubConnectionRepository.js';
import { query } from '../db/pool.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import { analysisQueue, type IngestionJobData } from '../queues/definitions.js';
import { IntegrationNotConfiguredError } from '../utils/errors.js';
import { uploadSnapshotArchive } from './s3Service.js';

/**
 * Ingestion stage of the Aegis pipeline.
 *
 * Responsibilities (real, not mocked):
 *  1. Resolve a GitHub access token for the repository's owning Aegis user.
 *  2. Download a tarball snapshot of the exact commit SHA the scan is pinned
 *     to, directly from GitHub's REST API (`GET /repos/{owner}/{repo}/tarball/{ref}`).
 *  3. Extract it into an isolated per-scan working directory under
 *     `SANDBOX_WORKDIR` (this is the same on-disk sandbox root that will
 *     later host build/test validation runs — see Phase 3+).
 *  4. Walk the extracted tree with an explicit iterative DFS (stack-based,
 *     not recursive — real DSA per project requirements, and avoids call-stack
 *     depth issues on very deep trees) to compute basic repository stats
 *     (file count, lines of code) while skipping VCS/dependency/build noise.
 *  5. Persist those stats, record the commit, advance the scan_stages row,
 *     and publish live WebSocket events for the frontend's pipeline view.
 *  6. Enqueue the next pipeline stage (`aegis-analysis`) — no analysis worker
 *     consumes it yet (that is the next milestone), so the job will sit
 *     `waiting` in that queue exactly like the ingestion job did before this
 *     worker existed. This is the same honestly-incomplete pattern already
 *     documented in docs/PROGRESS.md, one stage further along.
 *
 * AWS S3 archival (real, via `services/s3Service.ts`): the raw downloaded
 * tarball is uploaded to S3 under `snapshots/{repositoryId}/{scanId}/
 * source.tar.gz` BEFORE local extraction, and the resulting object key is
 * persisted to `scans.s3_snapshot_key` on success. This is genuinely
 * best-effort: if `AWS_REGION`/`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/
 * `AWS_S3_BUCKET` are not all configured, or if a configured upload
 * genuinely fails (network/auth/bucket error), the ingestion job still
 * succeeds using the local-disk extraction (`scan_stages.INGESTION.metadata
 * .localSnapshotPath`) that every downstream stage already reads — nothing
 * is ever silently pretended to have been uploaded.
 */

const DIRECTORY_IGNORE_LIST = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'coverage',
  'vendor',
  'target',
  '.venv',
  'venv',
  '__pycache__',
  '.turbo',
  '.cache',
  '.wrangler',
]);

// A conservative allow-list of extensions counted as "source" for the
// lines-of-code metric. Binary/media/lockfiles are walked (for file count)
// but excluded from line counting.
const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.rb', '.go', '.rs', '.java', '.kt', '.c', '.h', '.cc', '.cpp', '.hpp',
  '.cs', '.php', '.swift', '.m', '.scala', '.sh', '.bash',
  '.json', '.yml', '.yaml', '.toml', '.md', '.mdx', '.sql',
  '.html', '.css', '.scss', '.less', '.vue', '.svelte',
]);

const MAX_FILE_BYTES_FOR_LINE_COUNT = 2 * 1024 * 1024; // 2 MB — skip huge generated/data files

interface TreeStats {
  fileCount: number;
  linesOfCode: number;
}

/**
 * Iterative depth-first traversal of the extracted repository tree.
 *
 * Implemented explicitly with a stack (rather than recursive `fs.readdir`
 * calls or a library) so this is a real, auditable DSA choice: DFS is the
 * natural fit for "visit every file under a root directory, skipping whole
 * subtrees by name" — BFS would offer no benefit here since traversal order
 * doesn't matter and DFS uses O(depth) auxiliary memory for the explicit
 * stack of pending directories, which is smaller than BFS's O(width) frontier
 * for typical wide-and-shallow `node_modules`-style trees (irrelevant here
 * since those are skipped, but relevant for large monorepo source trees).
 */
async function walkRepositoryTreeDFS(rootDir: string): Promise<TreeStats> {
  let fileCount = 0;
  let linesOfCode = 0;

  const stack: string[] = [rootDir];

  while (stack.length > 0) {
    const currentDir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      logger.warn({ err, currentDir }, 'Failed to read directory during ingestion tree walk, skipping');
      continue;
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (DIRECTORY_IGNORE_LIST.has(entry.name) || entry.name.startsWith('.git')) {
          continue;
        }
        stack.push(path.join(currentDir, entry.name));
        continue;
      }

      if (!entry.isFile()) continue; // skip symlinks/sockets/etc.

      fileCount += 1;

      const ext = path.extname(entry.name).toLowerCase();
      if (!TEXT_EXTENSIONS.has(ext)) continue;

      const fullPath = path.join(currentDir, entry.name);
      try {
        const stat = await fsp.stat(fullPath);
        if (stat.size > MAX_FILE_BYTES_FOR_LINE_COUNT) continue;
        const contents = await fsp.readFile(fullPath, 'utf-8');
        // Count newlines; add 1 for a non-empty final line without a trailing \n.
        const newlineCount = (contents.match(/\n/g) || []).length;
        linesOfCode += contents.length > 0 ? newlineCount + 1 : 0;
      } catch (err) {
        logger.debug({ err, fullPath }, 'Skipping unreadable file during line count');
      }
    }
  }

  return { fileCount, linesOfCode };
}

async function ensureDir(dir: string): Promise<void> {
  await fsp.mkdir(dir, { recursive: true });
}

/**
 * Downloads a tarball snapshot of `owner/repo` pinned to `ref` (a commit SHA
 * or branch name) directly from the GitHub REST API, using the caller's
 * GitHub access token. Returns the path to the downloaded `.tar.gz` file.
 *
 * Uses the platform `fetch` (Node 22 has it built in) rather than Octokit's
 * typed tarball helper so we have direct, unambiguous control over reading
 * the response as raw bytes and streaming them to disk — Octokit's generated
 * types for this binary endpoint are awkward to consume correctly from
 * TypeScript, whereas the raw REST contract (GitHub redirects a signed
 * `Authorization`-bearing GET to codeload.github.com, `fetch` follows
 * redirects by default) is simple and well-documented.
 */
async function downloadTarball(params: {
  owner: string;
  repo: string;
  ref: string;
  accessToken: string;
  destArchivePath: string;
}): Promise<void> {
  const url = `https://api.github.com/repos/${params.owner}/${params.repo}/tarball/${params.ref}`;
  const response = await fetch(url, {
    headers: {
      Authorization: `token ${params.accessToken}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Aegis-Ingestion-Worker',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    redirect: 'follow',
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `GitHub tarball download failed: HTTP ${response.status} ${response.statusText} — ${body.slice(0, 500)}`
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  await ensureDir(path.dirname(params.destArchivePath));
  await fsp.writeFile(params.destArchivePath, Buffer.from(arrayBuffer));
}

export interface IngestionResult {
  fileCount: number;
  linesOfCode: number;
  localSnapshotPath: string;
}

export async function processIngestionJob(data: IngestionJobData): Promise<IngestionResult> {
  const { scanId, repositoryId, branch, commitSha } = data;

  const scan = await findScanById(scanId);
  if (!scan) {
    // The scan row is the source of truth; if it's gone (deleted, or a stale
    // retried job from a previous DB) there is nothing sensible to do or
    // retry — tell BullMQ not to keep retrying.
    throw new UnrecoverableError(`Scan ${scanId} not found — cannot process ingestion job`);
  }

  const repository = await findRepositoryById(repositoryId);
  if (!repository) {
    throw new UnrecoverableError(`Repository ${repositoryId} not found — cannot process ingestion job`);
  }

  await updateScanStatus(scanId, 'running', { started: true });
  await upsertScanStage(scanId, 'INGESTION', { status: 'running', progress: 0, started: true });
  await publishScanEvent('INGESTION_STARTED', scanId, repositoryId, { branch, commitSha });

  const accessToken = await getGithubAccessTokenForUser(repository.ownerId);
  if (!accessToken) {
    const message =
      'No GitHub connection found for this repository\'s owner — cannot download the repository snapshot. ' +
      'Connect a GitHub account via /api/auth/github before scans can run.';
    await upsertScanStage(scanId, 'INGESTION', {
      status: 'failed',
      message,
      finished: true,
    });
    await updateScanStatus(scanId, 'failed', { errorMessage: message, finished: true });
    await publishScanEvent('SCAN_FAILED', scanId, repositoryId, { stage: 'INGESTION', reason: message });
    // Not something a retry can ever fix — stop BullMQ from retrying.
    throw new UnrecoverableError(message);
  }

  const scanWorkDir = path.join(config.SANDBOX_WORKDIR, 'scans', scanId);
  const archivePath = path.join(scanWorkDir, 'source.tar.gz');
  const extractDir = path.join(scanWorkDir, 'repo');

  try {
    await ensureDir(extractDir);

    logger.info(
      { scanId, repositoryId, owner: repository.owner, repo: repository.name, ref: commitSha },
      'Downloading repository tarball from GitHub'
    );
    await downloadTarball({
      owner: repository.owner,
      repo: repository.name,
      ref: commitSha,
      accessToken,
      destArchivePath: archivePath,
    });

    // Upload the raw downloaded archive to S3 BEFORE extracting/deleting it
    // locally, so the durable artifact is the exact byte-for-byte tarball
    // GitHub served, not a re-packed copy. Best-effort-but-honest: if S3 is
    // not configured, this is skipped and logged (never fabricated); if S3
    // IS configured but the upload genuinely fails (network/auth/bucket
    // error), that failure is logged but does NOT fail the whole ingestion
    // job — the snapshot simply falls back to local-disk-only, exactly as
    // it always has, and `scans.s3_snapshot_key` stays NULL.
    let s3SnapshotKey: string | null = null;
    if (isAwsS3Configured()) {
      try {
        s3SnapshotKey = await uploadSnapshotArchive({ scanId, repositoryId, archivePath });
        await updateScanS3SnapshotKey(scanId, s3SnapshotKey);
      } catch (s3Err) {
        logger.error(
          { err: s3Err, scanId, repositoryId },
          'S3 snapshot upload failed — continuing with local-disk-only storage for this scan'
        );
      }
    } else {
      logger.info({ scanId }, 'AWS S3 not configured — snapshot stays on local disk only');
    }

    await upsertScanStage(scanId, 'INGESTION', { progress: 40, message: 'Extracting snapshot' });

    // GitHub tarballs wrap everything in a single top-level
    // `{owner}-{repo}-{shortsha}/` directory — `strip: 1` removes it so
    // `extractDir` directly contains the repository root.
    await tar.extract({ file: archivePath, cwd: extractDir, strip: 1, gzip: true });
    await fsp.rm(archivePath, { force: true });

    await upsertScanStage(scanId, 'INGESTION', { progress: 70, message: 'Computing repository statistics' });

    const stats = await walkRepositoryTreeDFS(extractDir);

    await updateRepositoryStats(repositoryId, {
      fileCount: stats.fileCount,
      linesOfCode: stats.linesOfCode,
      lastScanAt: new Date(),
    });

    // Record the commit for traceability (idempotent — a scan re-run against
    // the same commit SHA is a no-op here thanks to the unique constraint).
    await query(
      `INSERT INTO commits (repository_id, sha, branch_name, message)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (repository_id, sha) DO NOTHING`,
      [repositoryId, commitSha, branch, null]
    );

    await upsertScanStage(scanId, 'INGESTION', {
      status: 'completed',
      progress: 100,
      message: `Ingested ${stats.fileCount} files (${stats.linesOfCode} lines)`,
      metadata: { localSnapshotPath: extractDir, s3SnapshotKey },
      finished: true,
    });
    await publishScanEvent('INGESTION_COMPLETED', scanId, repositoryId, {
      fileCount: stats.fileCount,
      linesOfCode: stats.linesOfCode,
    });

    // Hand off to the next pipeline stage. No worker consumes
    // `aegis-analysis` yet — this job will sit `waiting`, exactly like the
    // ingestion job itself did before this worker was written, until the
    // analysis worker (next milestone, C++ engine + gRPC bridge) exists.
    await upsertScanStage(scanId, 'ANALYSIS', { status: 'pending', progress: 0 });
    await analysisQueue.add('analyze', { scanId, repositoryId });

    logger.info({ scanId, repositoryId, ...stats }, 'Ingestion stage completed');

    return { ...stats, localSnapshotPath: extractDir };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, scanId, repositoryId }, 'Ingestion stage failed');
    await upsertScanStage(scanId, 'INGESTION', { status: 'failed', message, finished: true });
    await updateScanStatus(scanId, 'failed', { errorMessage: message, finished: true });
    await publishScanEvent('SCAN_FAILED', scanId, repositoryId, { stage: 'INGESTION', reason: message });

    if (err instanceof IntegrationNotConfiguredError || err instanceof UnrecoverableError) {
      throw err;
    }
    // Transient errors (network blip, GitHub rate limit, etc.) are rethrown
    // as-is so BullMQ's configured exponential-backoff retry (3 attempts)
    // gets a chance to succeed on a later attempt.
    throw err;
  }
}
