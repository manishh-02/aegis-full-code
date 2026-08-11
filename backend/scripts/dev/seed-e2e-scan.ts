/**
 * One-off E2E seed script (NOT part of tracked source, lives in /tmp).
 *
 * Purpose: prove the aegis-analysis worker genuinely consumes a real BullMQ
 * job end-to-end (real gRPC call to the C++ engine, real Postgres writes),
 * WITHOUT fabricating GitHub OAuth credentials (which POST /api/repositories
 * /:id/scans would otherwise require to resolve a commit SHA).
 *
 * Approach: directly reuse the app's own repository/queue modules to:
 *   1. Create a `repositories` row owned by the already-registered e2e test
 *      user (no GitHub OAuth needed for a direct-insert style repo record).
 *   2. Create a `scans` row + mark its INGESTION stage as already
 *      `completed`, with metadata.localSnapshotPath pointing at a real,
 *      already-proven-analyzable local directory (backend/src) -- this is
 *      exactly the contract analysisService.ts's extractLocalSnapshotPath()
 *      expects, and mirrors what ingestionService.ts would have written on
 *      a real successful ingestion.
 *   3. Enqueue a real job onto analysisQueue, exactly as ingestionService.ts
 *      does after a successful ingestion.
 *
 * Run with: npx tsx /tmp/seed-e2e-scan.ts   (from backend/ cwd)
 */
import { createRepository, listRepositoriesForOwner } from './src/db/repositories/repositoryRepository.js';
import { createScan, upsertScanStage } from './src/db/repositories/scanRepository.js';
import { analysisQueue } from './src/queues/definitions.js';
import { query } from './src/db/pool.js';

const TEST_USER_ID = 'e2bc6796-5fbd-44b8-8a97-b447feaea3cf';
const LOCAL_SNAPSHOT_PATH = '/home/user/webapp/backend/src';

async function main() {
  // 1. Find or create the repository row for the test user.
  const existing = await listRepositoriesForOwner(TEST_USER_ID);
  let repo = existing.find((r) => r.fullName === 'e2e-test/aegis-backend-src');

  if (!repo) {
    repo = await createRepository({
      ownerId: TEST_USER_ID,
      githubRepoId: 999999001,
      fullName: 'e2e-test/aegis-backend-src',
      name: 'aegis-backend-src',
      owner: 'e2e-test',
      defaultBranch: 'main',
      isPrivate: false,
      description: 'Synthetic repository row for E2E BullMQ pipeline verification (no real GitHub repo).',
      htmlUrl: 'https://github.com/e2e-test/aegis-backend-src',
      installationId: null,
      language: 'TypeScript',
    });
    console.log('[seed] created repository', repo.id);
  } else {
    console.log('[seed] reusing existing repository', repo.id);
  }

  // 2. Create a scan row (triggeredBy 'manual', by the test user).
  const scan = await createScan({
    repositoryId: repo.id,
    triggeredBy: 'manual',
    triggeredByUserId: TEST_USER_ID,
    branch: repo.defaultBranch,
    commitSha: 'e2e0000000000000000000000000000000000e2',
  });
  console.log('[seed] created scan', scan.id);

  // Mark QUEUED completed (createScan already inserted it as 'pending').
  await upsertScanStage(scan.id, 'QUEUED', { status: 'completed', progress: 100, started: true, finished: true });

  // Mark INGESTION as already 'completed', with the localSnapshotPath
  // metadata that analysisService.ts's extractLocalSnapshotPath() reads.
  await upsertScanStage(scan.id, 'INGESTION', {
    status: 'completed',
    progress: 100,
    message: 'Synthetic ingestion for E2E pipeline verification (no real GitHub download).',
    metadata: { localSnapshotPath: LOCAL_SNAPSHOT_PATH, fileCount: null, synthetic: true },
    started: true,
    finished: true,
  });

  // Mark scan status as running (mirrors what ingestion would have done).
  await query(`UPDATE scans SET status = 'running', started_at = now() WHERE id = $1`, [scan.id]);

  // Mark ANALYSIS stage pending (mirrors ingestionService.ts's hand-off).
  await upsertScanStage(scan.id, 'ANALYSIS', { status: 'pending', progress: 0 });

  // 3. Enqueue the real BullMQ job exactly as ingestionService.ts does.
  const job = await analysisQueue.add('analyze', { scanId: scan.id, repositoryId: repo.id });
  console.log('[seed] enqueued analysisQueue job', job.id, 'for scan', scan.id);

  console.log('\n=== SEED COMPLETE ===');
  console.log('scanId:', scan.id);
  console.log('repositoryId:', repo.id);
  console.log('Watch: pm2 logs aegis-ingestion-worker --nostream');
  console.log(`Then check: SELECT * FROM analysis_results WHERE scan_id = '${scan.id}';`);
  console.log(`Then check: SELECT * FROM findings WHERE scan_id = '${scan.id}';`);
  console.log(`Then check: SELECT name, status, progress FROM scan_stages WHERE scan_id = '${scan.id}' ORDER BY name;`);

  process.exit(0);
}

main().catch((err) => {
  console.error('[seed] FAILED', err);
  process.exit(1);
});
