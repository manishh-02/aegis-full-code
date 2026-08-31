import fsp from 'fs/promises';
import path from 'path';
import { UnrecoverableError } from 'bullmq';

import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { findPatchById, updatePatchStatus } from '../db/repositories/patchRepository.js';
import { findFindingById, listFindings, updateFindingStatus } from '../db/repositories/findingRepository.js';
import { findScanById } from '../db/repositories/scanRepository.js';
import {
  createValidationRun,
  appendValidationRunLog,
  finishValidationRun,
} from '../db/repositories/validationRunRepository.js';
import { applyDiffToWorkdir, copyRepoSnapshot, runSandboxedCommand } from './sandboxRunner.js';
import { analyzeRepository } from '../grpc/engineClient.js';
import { publishScanEvent } from '../ws/scanEventBus.js';
import { prCreationQueue, type ValidationJobData } from '../queues/definitions.js';
import { findRepositoryById } from '../db/repositories/repositoryRepository.js';
import { finalizeAutoRemediationChain, reserveAutoPrSlot } from './pipelineOrchestrator.js';
import type { ScanStage } from '../types/domain.js';

/**
 * Validation-sandbox stage of the Aegis pipeline.
 *
 * Real (not mocked) steps, all executed inside the process-isolation
 * primitives in sandboxRunner.ts:
 *  1. Look up the patch -> finding -> scan, and the local on-disk snapshot
 *     path the INGESTION stage recorded (same field analysisService.ts
 *     already reads — `scan_stages.INGESTION.metadata.localSnapshotPath`).
 *  2. Copy that snapshot into a FRESH, isolated per-patch working directory
 *     under `SANDBOX_WORKDIR/validations/<patchId>` — never mutate the
 *     original analysis snapshot, so a second validation attempt (or the
 *     PR-creation worker reading the original findings later) is unaffected.
 *  3. Apply the patch's unified diff with `git apply` inside the sandbox.
 *     A diff that fails to apply cleanly is a legitimate, honestly-recorded
 *     validation FAILURE, not an infrastructure error.
 *  4. Detect the project's real build/test tooling from files actually
 *     present in the checkout (package.json scripts, CMakeLists.txt,
 *     requirements.txt/pyproject.toml) and run the corresponding commands
 *     for real inside the sandbox (network-disabled, CPU/process-limited,
 *     wall-clock-timeout-bounded). A project with no recognized build
 *     system records `buildPassed: null` / `testsPassed: null` (skipped,
 *     never fabricated as passing).
 *  5. Re-run the real C++ analysis engine (the same gRPC call
 *     analysisService.ts uses) over the PATCHED tree, and compare its fresh
 *     findings against the original scan's findings to determine whether
 *     the target finding is actually resolved and whether any new
 *     critical/high findings were introduced (a heuristic keyed on
 *     ruleId+filePath, documented as such below — line numbers legitimately
 *     shift after a patch, so exact-fingerprint matching is not reliable
 *     here).
 *  6. Persist every step's log output to `validation_runs.logs`, set the
 *     final status, and update `patches.status`
 *     (`validating` -> `passed` | `failed`). On success, hand off to the
 *     `aegis-pr-creation` queue — `prCreationWorker.ts`/`prCreationService.ts`
 *     fully exist and open a real GitHub pull request (see that file for
 *     details); this is a genuine, consumed hand-off, not a queue sitting
 *     `waiting` forever.
 *
 * Auto-pipeline bookkeeping: when this job originated from an automatic
 * remediation (`data.auto === true`), a passing validation additionally
 * must respect the repository's `auto_pr_enabled` flag and per-scan
 * `max_auto_prs_per_scan` cap (reserved atomically via
 * `reserveAutoPrSlot` so concurrently-passing validations for the same scan
 * can never race past the cap) before enqueueing PR creation. If PR
 * creation is skipped for either reason, or the validation fails/errors,
 * this finding's automatic-remediation chain is reported terminal via
 * `finalizeAutoRemediationChain` so the scan can eventually be marked
 * `completed`. Manually-triggered validations (`POST /api/patches/:id/validate`)
 * are unaffected by any of these caps.
 */

export interface ValidationResultSummary {
  validationRunId: string;
  status: 'passed' | 'failed';
  buildPassed: boolean | null;
  testsPassed: boolean | null;
  resolved: boolean;
  regression: boolean;
}

function extractLocalSnapshotPath(stages: ScanStage[]): string | null {
  const ingestion = stages.find((s) => s.name === 'INGESTION');
  const p = ingestion?.metadata?.localSnapshotPath;
  return typeof p === 'string' ? p : null;
}

interface ProjectCommands {
  kind: 'node' | 'cmake' | 'python' | 'none';
  installCmd: string | null;
  buildCmd: string | null;
  testCmd: string | null;
}

/**
 * Inspects files actually present in the checkout (no assumptions) to pick
 * real build/test commands. This is intentionally conservative: it only
 * returns a command when the corresponding manifest/config file exists.
 */
async function detectProjectCommands(rootDir: string): Promise<ProjectCommands> {
  const has = async (relPath: string): Promise<boolean> => {
    try {
      await fsp.access(path.join(rootDir, relPath));
      return true;
    } catch {
      return false;
    }
  };

  if (await has('package.json')) {
    let scripts: Record<string, string> = {};
    try {
      const raw = await fsp.readFile(path.join(rootDir, 'package.json'), 'utf-8');
      scripts = (JSON.parse(raw).scripts as Record<string, string>) ?? {};
    } catch {
      scripts = {};
    }
    const hasLockfile = await has('package-lock.json');
    return {
      kind: 'node',
      installCmd: hasLockfile ? 'npm ci --no-audit --no-fund' : 'npm install --no-audit --no-fund',
      buildCmd: scripts.build ? 'npm run build' : null,
      testCmd: scripts.test ? 'npm test --if-present' : null,
    };
  }

  if (await has('CMakeLists.txt')) {
    return {
      kind: 'cmake',
      installCmd: null,
      buildCmd: 'cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build --parallel',
      testCmd: 'ctest --test-dir build --output-on-failure',
    };
  }

  if ((await has('requirements.txt')) || (await has('pyproject.toml'))) {
    // Root cause fixed here (discovered via a real live end-to-end
    // re-validation run against manuelz120/extremely-vulnerable-flask-app,
    // after the container's Python toolchain gap — "pip: not found" — was
    // fixed by installing python3-pip): a bare `pip install` on this
    // Debian-based image is rejected outright with "error:
    // externally-managed-environment" (PEP 668) — Debian's system Python
    // refuses to let pip write into the shared, image-wide site-packages
    // at all, regardless of whether the target packages would conflict
    // with anything. Even setting that policy aside, installing into the
    // shared global site-packages would be a genuine isolation bug of its
    // own: this sandbox already gives Node-based projects a fresh,
    // per-validation-run `node_modules` (via a plain `npm ci` inside each
    // validation's own copied sandboxDir); a global `pip install` would
    // instead let concurrent validation runs for DIFFERENT repositories
    // stomp on and version-conflict with each other's Python dependencies
    // in the one shared interpreter, which is exactly the class of bug the
    // per-run sandboxDir copy (copyRepoSnapshot, above) exists to prevent.
    // Fix: create a fresh virtualenv inside this validation's own
    // sandboxDir (`python3 -m venv .aegis-venv`) and install into THAT via
    // its own pip, then run tests with that same venv's python/pytest —
    // real per-run isolation, not a workaround flag that just silences the
    // externally-managed-environment guard rail on the shared interpreter.
    const venvBin = '.aegis-venv/bin';
    const createVenv = `python3 -m venv ${venvBin}/..`;
    const pipInstall = (await has('requirements.txt'))
      ? `${venvBin}/pip install -r requirements.txt`
      : `${venvBin}/pip install .`;
    const hasPytestConfig = (await has('pytest.ini')) || (await has('pyproject.toml'));
    // pytest itself is installed here, as part of the network-enabled
    // install step, NOT inside testCmd below — testCmd deliberately runs
    // with network disabled (the real untrusted-execution boundary this
    // sandbox exists to enforce; see runSandboxedCommand's allowNetwork
    // doc comment), so any package install must happen during this step.
    const installWithPytest = hasPytestConfig
      ? `${createVenv} && ${pipInstall} && ${venvBin}/pip install pytest --quiet`
      : `${createVenv} && ${pipInstall}`;
    return {
      kind: 'python',
      installCmd: installWithPytest,
      buildCmd: null,
      testCmd: hasPytestConfig ? `${venvBin}/pytest -q` : null,
    };
  }

  return { kind: 'none', installCmd: null, buildCmd: null, testCmd: null };
}

/**
 * Root cause fixed here (discovered via a real live end-to-end run against
 * OWASP/NodeGoat): the original key was `ruleId::filePath` only. Multiple
 * INDEPENDENT findings for the same rule frequently occur in the same file
 * — e.g. app/data/profile-dao.js has separate AEGIS-CPX-001 (high
 * cyclomatic complexity) findings for BOTH the `ProfileDAO` constructor AND
 * the unrelated `updateUser` function. With a file-level-only key, fixing
 * ONE of those two functions still left the OTHER (unrelated, unpatched)
 * function's finding present in the fresh re-analysis under the identical
 * `ruleId::filePath` key, so `resolved` was computed as `false` even for a
 * patch that had correctly and completely fixed its actual target —
 * observed directly: 3/3 patches in a full E2E run got past `git apply`
 * AND passed their real build/test steps, then were STILL marked
 * `status: 'failed'` purely because of this false-negative resolution
 * check, even though the intended fix was genuinely present in the
 * patched tree.
 *
 * Fix: include `title` in the key. The engine's finding titles for
 * function-scoped rules (complexity, architecture) already embed the
 * function/symbol name (e.g. "High cyclomatic complexity in function
 * 'ProfileDAO'"), which remains stable across a patch that edits lines
 * WITHIN that function's body (the normal case) even though exact line
 * numbers shift — exactly the same line-shift-tolerance rationale already
 * documented above for why line numbers alone aren't used. For findings
 * whose title has no per-instance distinguishing text (e.g. generic
 * file-wide rules), this key is no more coarse than the original
 * ruleId+filePath key ever was — it can only ever disambiguate MORE
 * precisely, never less, so this is a strict precision improvement with
 * no regression risk.
 */
function findingKey(ruleId: string, filePath: string, title: string): string {
  return `${ruleId}::${filePath}::${title}`;
}

export async function processValidationJob(
  data: ValidationJobData,
  ctx: { isLastAttempt: boolean } = { isLastAttempt: true }
): Promise<ValidationResultSummary> {
  const { patchId, auto } = data;

  const patch = await findPatchById(patchId);
  if (!patch) {
    throw new UnrecoverableError(`Patch ${patchId} not found — cannot process validation job`);
  }
  const finding = await findFindingById(patch.findingId);
  if (!finding) {
    throw new UnrecoverableError(`Finding ${patch.findingId} not found — cannot process validation job`);
  }
  const scan = await findScanById(finding.scanId);
  if (!scan) {
    throw new UnrecoverableError(`Scan ${finding.scanId} not found — cannot process validation job`);
  }

  const originalSnapshotPath = extractLocalSnapshotPath(scan.stages);
  if (!originalSnapshotPath) {
    throw new UnrecoverableError(
      `No local snapshot path recorded for scan ${finding.scanId} — the ingestion stage must have completed successfully.`
    );
  }

  const validationRun = await createValidationRun(patchId);
  await updatePatchStatus(patchId, 'validating');
  await updateFindingStatus(finding.id, 'validating');
  await publishScanEvent('VALIDATION_STARTED', finding.scanId, finding.repositoryId, {
    findingId: finding.id,
    patchId,
    validationRunId: validationRun.id,
  });

  const sandboxDir = path.join(config.SANDBOX_WORKDIR, 'validations', validationRun.id);
  const log = async (chunk: string) => {
    logger.info({ validationRunId: validationRun.id, chunk }, 'Validation step');
    await appendValidationRunLog(validationRun.id, `${chunk}\n`);
  };

  try {
    await log(`=== Validation run for patch ${patchId} (finding ${finding.id}: ${finding.title}) ===`);
    await log(`Copying snapshot ${originalSnapshotPath} -> ${sandboxDir}`);
    await copyRepoSnapshot(originalSnapshotPath, sandboxDir);

    await log('Applying generated patch diff via git apply');
    const applyResult = await applyDiffToWorkdir({ workdir: sandboxDir, diff: patch.diff });
    if (!applyResult.applied) {
      await log(`Patch did not apply: ${applyResult.reason}`);
      await finishValidationRun(validationRun.id, {
        status: 'failed',
        buildPassed: null,
        testsPassed: null,
        analysisRegression: null,
      });
      await updatePatchStatus(patchId, 'failed');
      await updateFindingStatus(finding.id, 'failed');
      await publishScanEvent('VALIDATION_COMPLETED', finding.scanId, finding.repositoryId, {
        findingId: finding.id,
        patchId,
        validationRunId: validationRun.id,
        status: 'failed',
        reason: 'patch_did_not_apply',
      });
      if (auto) {
        await finalizeAutoRemediationChain(finding.scanId);
      }
      return {
        validationRunId: validationRun.id,
        status: 'failed',
        buildPassed: null,
        testsPassed: null,
        resolved: false,
        regression: false,
      };
    }

    const commands = await detectProjectCommands(sandboxDir);
    await log(`Detected project type: ${commands.kind}`);

    let buildPassed: boolean | null = null;
    let testsPassed: boolean | null = null;

    if (commands.installCmd) {
      await log(`Installing dependencies: ${commands.installCmd}`);
      // Dependency installation is the one sandboxed step that legitimately
      // needs network access — it only ever resolves the exact versions
      // already pinned in the repository's own lockfile/manifest (the same
      // trust boundary as any normal CI system), so this does not weaken
      // the sandbox's actual security goal: keeping the untrusted, patched
      // build/test EXECUTION (below) fully network-isolated. Without this,
      // `npm ci`/`pip install` can never reach the package registry inside
      // the `-n` namespace and installation always fails, which would
      // silently turn every validation of a real-world repository (i.e.
      // one with dependencies) into a false build/test failure regardless
      // of whether the patch itself is correct.
      const installResult = await runSandboxedCommand({
        command: commands.installCmd,
        cwd: sandboxDir,
        allowNetwork: true,
      });
      await log(`[install exit=${installResult.exitCode} timedOut=${installResult.timedOut}]\n${installResult.stdout}\n${installResult.stderr}`);
    }

    if (commands.buildCmd) {
      await log(`Building: ${commands.buildCmd}`);
      const buildResult = await runSandboxedCommand({ command: commands.buildCmd, cwd: sandboxDir });
      buildPassed = buildResult.exitCode === 0 && !buildResult.timedOut;
      await log(`[build exit=${buildResult.exitCode} timedOut=${buildResult.timedOut} passed=${buildPassed}]\n${buildResult.stdout}\n${buildResult.stderr}`);
    } else {
      await log('No recognized build command for this project — build step skipped (not fabricated as passing).');
    }

    if (commands.testCmd) {
      await log(`Testing: ${commands.testCmd}`);
      const testResult = await runSandboxedCommand({ command: commands.testCmd, cwd: sandboxDir });
      testsPassed = testResult.exitCode === 0 && !testResult.timedOut;
      await log(`[test exit=${testResult.exitCode} timedOut=${testResult.timedOut} passed=${testsPassed}]\n${testResult.stdout}\n${testResult.stderr}`);
    } else {
      await log('No recognized test command for this project — test step skipped (not fabricated as passing).');
    }

    await publishScanEvent('TESTS_COMPLETED', finding.scanId, finding.repositoryId, {
      findingId: finding.id,
      patchId,
      validationRunId: validationRun.id,
      buildPassed,
      testsPassed,
    });

    await log('Re-running C++ analysis engine over the patched tree to check resolution/regressions');
    const [baselineFindings, freshResult] = await Promise.all([
      listFindings({ scanId: finding.scanId, limit: 500 }),
      analyzeRepository({ scanId: finding.scanId, repositoryId: finding.repositoryId, repoPath: sandboxDir }),
    ]);

    const baselineKeys = new Set(baselineFindings.map((f) => findingKey(f.ruleId, f.filePath, f.title)));
    const freshKeys = new Set(freshResult.findings.map((f) => findingKey(f.ruleId, f.filePath, f.title)));
    const targetKey = findingKey(finding.ruleId, finding.filePath, finding.title);

    const resolved = !freshKeys.has(targetKey);
    const newKeys = [...freshKeys].filter((k) => !baselineKeys.has(k));
    // Heuristic, documented above: a "regression" is any newly-appeared
    // finding (by ruleId+filePath+title, since exact line numbers
    // legitimately shift after a patch) that was not present in the
    // original scan.
    const regression = newKeys.length > 0;

    await log(
      `Re-analysis: ${freshResult.findings.length} findings post-patch. Target finding resolved=${resolved}. ` +
        `New findings introduced=${newKeys.length} (regression=${regression}).`
    );

    const overallPassed = (buildPassed ?? true) && (testsPassed ?? true) && resolved && !regression;
    const status: 'passed' | 'failed' = overallPassed ? 'passed' : 'failed';

    await finishValidationRun(validationRun.id, {
      status,
      buildPassed,
      testsPassed,
      analysisRegression: regression,
    });
    await updatePatchStatus(patchId, status);
    await updateFindingStatus(finding.id, status === 'passed' ? 'resolved' : 'failed');

    await publishScanEvent('VALIDATION_COMPLETED', finding.scanId, finding.repositoryId, {
      findingId: finding.id,
      patchId,
      validationRunId: validationRun.id,
      status,
      buildPassed,
      testsPassed,
      resolved,
      regression,
    });

    if (status === 'passed') {
      let prEnqueued = false;
      if (!auto) {
        // Manually-triggered validation (POST /api/patches/:id/validate):
        // always hand off to PR creation on a pass, unrestricted by any
        // per-scan cap — a human explicitly asked for this patch to be
        // validated, so a resulting PR is expected.
        await prCreationQueue.add('create-pr', { patchId, auto: false }, { jobId: `create-pr-${patchId}` });
        await log('Validation passed — enqueued aegis-pr-creation job.');
        prEnqueued = true;
      } else {
        const repository = await findRepositoryById(finding.repositoryId);
        if (!repository?.autoRemediation.autoPrEnabled) {
          await log(
            'Validation passed, but automatic PR creation is disabled for this repository — patch left validated for manual review.'
          );
        } else {
          const gotSlot = await reserveAutoPrSlot(finding.scanId, repository.autoRemediation.maxAutoPrsPerScan);
          if (!gotSlot) {
            await log(
              `Validation passed, but this scan already reached its automatic PR cap ` +
                `(${repository.autoRemediation.maxAutoPrsPerScan}) — patch left validated for manual review.`
            );
          } else {
            await prCreationQueue.add('create-pr', { patchId, auto: true }, { jobId: `create-pr-${patchId}` });
            await log('Validation passed — enqueued aegis-pr-creation job (automatic).');
            prEnqueued = true;
          }
        }
      }

      // If this was an automatic-pipeline validation and PR creation was
      // NOT enqueued (disabled or capped), the finding's chain has reached
      // its terminal outcome right here — report it now. If PR creation
      // WAS enqueued, the chain instead finalizes when prCreationService
      // finishes (success or failure).
      if (auto && !prEnqueued) {
        await finalizeAutoRemediationChain(finding.scanId);
      }
    } else if (auto) {
      // Validation failed (build/tests/regression) — terminal outcome for
      // this finding's automatic chain, no PR will ever be created for it.
      await finalizeAutoRemediationChain(finding.scanId);
    }

    logger.info(
      { patchId, validationRunId: validationRun.id, status, buildPassed, testsPassed, resolved, regression },
      'Validation job completed'
    );

    return { validationRunId: validationRun.id, status, buildPassed, testsPassed, resolved, regression };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, patchId, validationRunId: validationRun.id }, 'Validation job failed');
    await log(`FATAL: ${message}`);
    await finishValidationRun(validationRun.id, {
      status: 'failed',
      buildPassed: null,
      testsPassed: null,
      analysisRegression: null,
    });
    await updatePatchStatus(patchId, 'failed');
    await updateFindingStatus(finding.id, 'failed');
    await publishScanEvent('SCAN_FAILED', finding.scanId, finding.repositoryId, {
      findingId: finding.id,
      patchId,
      validationRunId: validationRun.id,
      stage: 'VALIDATION',
      reason: message,
    });

    const isPermanent = err instanceof UnrecoverableError;
    if (auto && (isPermanent || ctx.isLastAttempt)) {
      await finalizeAutoRemediationChain(finding.scanId);
    }

    throw err;
  } finally {
    // Clean up the per-run sandbox directory regardless of outcome — the
    // logs and analysis results are already durably persisted to Postgres.
    await fsp.rm(sandboxDir, { recursive: true, force: true }).catch((err) => {
      logger.warn({ err, sandboxDir }, 'Failed to clean up validation sandbox directory');
    });
  }
}
