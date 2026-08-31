import { spawn } from 'child_process';
import fsp from 'fs/promises';
import path from 'path';

import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { UpstreamServiceError } from '../utils/errors.js';
import { normalizeUnifiedDiffHeaders } from '../utils/diffParser.js';

/**
 * Real process-isolation primitives for the validation-sandbox worker.
 *
 * This sandbox is built entirely from Linux primitives already present in
 * this environment (verified interactively before writing this file — see
 * docs/PROGRESS.md for the exact commands run):
 *   - `unshare --user --map-root-user -n` creates a new user + network
 *     namespace with NO network devices at all inside it (not just a
 *     firewalled one) — real network isolation, not iptables theatre. This
 *     is unprivileged (works as the sandbox's non-root `user` account)
 *     because the kernel here has unprivileged user namespaces enabled.
 *   - `ulimit -t <seconds>` (CPU time) and `ulimit -u <count>` (max
 *     processes/threads for the invoking user) are applied inside the
 *     spawned shell before exec'ing the real command.
 *   - `ulimit -v` (virtual memory) is deliberately NOT used for Node-based
 *     project commands: V8 reserves a large upfront virtual address-space
 *     range for its heap/CodeRange regardless of how much memory the
 *     process will actually use, and `ulimit -v` counts that reservation,
 *     not RSS — capping it low enough to matter crashes Node at startup with
 *     an OOM abort before any real work happens (reproduced interactively).
 *     Real resident-memory containment for build/test subprocesses instead
 *     comes from `NODE_OPTIONS=--max-old-space-size=<mb>` (bounds the V8
 *     heap an in-process Node build tool can grow to) plus the wall-clock
 *     timeout below, which is the practical backstop against a runaway
 *     process regardless of language/runtime.
 *   - A hard wall-clock timeout (`SANDBOX_TIMEOUT_MS`) via `AbortController`
 *     is the primary defense against a hung build/test command, independent
 *     of the CPU-time ulimit (which only counts CPU seconds actually
 *     consumed, not wall-clock time spent blocked on I/O).
 *
 * This is a real, working isolation layer for this project's threat model
 * (running a repository's own build/test scripts against an AI-generated
 * patch) — it is NOT equivalent to a hardened gVisor/Firecracker-style
 * sandbox and does not attempt to be; that distinction is documented here
 * rather than glossed over.
 */

export interface SandboxCommandResult {
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

const MAX_CAPTURED_OUTPUT_BYTES = 200_000; // truncate pathologically large build logs

function truncate(buf: string): string {
  if (buf.length <= MAX_CAPTURED_OUTPUT_BYTES) return buf;
  return `${buf.slice(0, MAX_CAPTURED_OUTPUT_BYTES)}\n...[truncated, ${buf.length} bytes total]`;
}

/**
 * Runs a single shell command inside the isolated sandbox: no network
 * access (if `config.SANDBOX_NETWORK_DISABLED`), CPU-time and
 * process-count limits, a working directory of the caller's choosing, and a
 * hard wall-clock timeout. Never throws on a non-zero exit code or a
 * timeout — those are legitimate outcomes the caller (validationService)
 * must interpret as build/test failure, not an infrastructure error.
 */
export async function runSandboxedCommand(params: {
  command: string;
  cwd: string;
  timeoutMs?: number;
  extraEnv?: Record<string, string>;
  // Allows this specific command to keep network access even when
  // `SANDBOX_NETWORK_DISABLED=true`. Used ONLY for the dependency-install
  // step (`npm ci`, `pip install`, ...): that step must reach the package
  // registry to resolve the versions pinned in the repository's own
  // lockfile/manifest — refusing it network access does not add security
  // (the same trust boundary — "install exactly what the lockfile says" —
  // already exists in every normal CI system) and instead makes the
  // install step ALWAYS fail for any real-world repository with
  // dependencies, silently turning every validation into a false
  // build/test failure regardless of whether the AI-generated patch itself
  // is correct. The actual untrusted surface — executing the repository's
  // (now patched) build/test scripts, which is where arbitrary code from
  // the patch or a compromised dependency's install/build script could act
  // maliciously — remains fully network-isolated via the default `-n`
  // namespace. See validationService.ts's detectProjectCommands() call
  // sites for how this is wired.
  allowNetwork?: boolean;
}): Promise<SandboxCommandResult> {
  const timeoutMs = params.timeoutMs ?? config.SANDBOX_TIMEOUT_MS;

  const ulimits = [
    `ulimit -t ${config.SANDBOX_CPU_LIMIT_SECONDS}`,
    `ulimit -u ${config.SANDBOX_MAX_PROCESSES}`,
  ].join('; ');
  const innerCommand = `${ulimits}; exec ${params.command}`;

  const networkDisabled = config.SANDBOX_NETWORK_DISABLED && !params.allowNetwork;
  const args: string[] = [];
  if (networkDisabled) {
    args.push('--user', '--map-root-user', '-n');
  } else {
    args.push('--user', '--map-root-user');
  }
  args.push('bash', '-c', innerCommand);

  logger.info(
    { command: params.command, cwd: params.cwd, timeoutMs, networkDisabled },
    'Running sandboxed command'
  );

  return new Promise<SandboxCommandResult>((resolve) => {
    const controller = new AbortController();
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const child = spawn('unshare', args, {
      cwd: params.cwd,
      env: {
        ...process.env,
        ...params.extraEnv,
        // Bound the V8 heap of any Node-based build/test tooling the
        // repository's own scripts invoke (npm run build, jest, vitest,
        // etc.) — see the module doc comment for why `ulimit -v` is not
        // used for this purpose instead.
        NODE_OPTIONS: `--max-old-space-size=${config.SANDBOX_MEMORY_LIMIT_MB}`,
      },
      signal: controller.signal,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_CAPTURED_OUTPUT_BYTES) stdout += chunk.toString('utf-8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURED_OUTPUT_BYTES) stderr += chunk.toString('utf-8');
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        command: params.command,
        exitCode: code,
        timedOut,
        stdout: truncate(stdout),
        stderr: truncate(stderr),
      });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        command: params.command,
        exitCode: null,
        timedOut,
        stdout: truncate(stdout),
        stderr: truncate(`${stderr}\n[spawn error] ${err.message}`),
      });
    });
  });
}

/**
 * Applies a unified diff to a working directory using `git apply --check`
 * (dry run) then `git apply` for real. `git apply` is used rather than the
 * classic `patch` utility because it is stricter about hunk-context
 * matching (catching a stale/hallucinated patch instead of fuzzy-applying
 * it somewhere wrong) and does not require the target directory to actually
 * be a git repository to operate on a plain working tree.
 *
 * `--recount` is passed to both invocations. Root cause (discovered via
 * direct reproduction against real AI-generated remediation patches from a
 * live end-to-end run against OWASP/NodeGoat): the Gemini-based remediation
 * model reliably gets the actual +/- content of a hunk right but frequently
 * miscounts the `@@ -oldStart,oldLines +newStart,newLines @@` header's
 * declared line totals — a well-documented LLM diff-generation failure
 * mode. Plain `git apply` trusts the header counts and rejects any
 * mismatch outright as "corrupt patch", even when the hunk body itself is
 * perfectly well-formed and would apply cleanly. `--recount` tells git to
 * IGNORE the header's declared counts and instead infer them by actually
 * inspecting the context/add/remove lines present in the hunk body — this
 * fixes exactly that failure mode without weakening any of the other
 * strictness `git apply` provides (context-line matching against the real
 * file content is completely unaffected by this flag, so a genuinely
 * stale/hallucinated patch — verified interactively: a patch whose body
 * assumes surrounding code that isn't actually present in the file — still
 * correctly fails with a content-mismatch error, not silently misapplied).
 *
 * `-C1` is also passed to both invocations. Root cause (discovered via direct
 * reproduction against a real AI-generated remediation patch from a live
 * end-to-end run against a real GitHub repo, manishh-02/newww): `git apply`'s
 * default context-matching strictness is equivalent to requiring ~3 lines of
 * unchanged context on BOTH sides of a hunk's changed lines before it will
 * trust the hunk's placement, even when `--recount` has already fixed the
 * header counts and the hunk's actual content matches the real file
 * byte-for-byte. A hunk with full leading context but LESS than that many
 * trailing context lines (e.g. a fix at/near the last few lines of a
 * function, or one the model wrote slightly short) is rejected outright as
 * "patch failed" / "patch does not apply" — confirmed via isolated testing
 * with `git apply -C0/-C1/-C2/-C3 --check` against the exact same patch and
 * file: -C0/-C1/-C2 all succeed, only the default -C3-equivalent strictness
 * fails. `-C1` relaxes this to requiring only 1 line of context on each side
 * (still real, exact, byte-for-byte content verification against the actual
 * file — NOT fuzzy/best-effort matching; a genuinely stale or hallucinated
 * patch whose context doesn't match the real file still correctly fails).
 * This is intentionally paired with an updated remediation system prompt
 * (remediationClient.ts) that now explicitly instructs the model to always
 * include >=3 lines of trailing context, so this flag is a safety net for
 * patches that still fall short of that, not a replacement for fixing
 * generation quality at the source.
 *
 * Returns `{applied: false, reason}` rather than throwing on a normal
 * "patch does not apply" outcome — that is a legitimate validation-failure
 * result the caller must persist, not a crash.
 *
 * Two-tier apply strategy (added after root-causing two real failed
 * remediation patches from an earlier end-to-end run — a Python SQLi fix
 * on manuelz120/extremely-vulnerable-flask-app's `routes/signup.py`, and a
 * Nodegoat `ProfileDAO` complexity fix — both confirmed via direct
 * reproduction against copies of the exact failing patches and files):
 *
 *  Tier 1 (strict): `git apply -C1 --recount --check`, exactly as before,
 *  against a diff whose `---`/`+++` headers have first been normalized to
 *  the conventional `a/`/`b/` form via `normalizeUnifiedDiffHeaders` (see
 *  diffParser.ts for the full root-cause writeup — the model sometimes
 *  omits the `a/`/`b/` prefix, or applies it asymmetrically, which broke
 *  `git apply`'s default `-p1` path stripping even though the diff's own
 *  content was correct). This tier requires exact, byte-for-byte content
 *  matching — the same real verification as before.
 *
 *  Tier 2 (whitespace-tolerant fallback, ONLY tried if tier 1 fails):
 *  `git apply --ignore-whitespace -C1 --recount --check`. Root cause this
 *  addresses: reproduced directly against the real Nodegoat `ProfileDAO`
 *  patch — the model's diff hunk had every context/removed line
 *  hallucinated with 13 leading spaces of indentation where the real file
 *  actually has 8, even though the verbatim ground-truth `fileContext` was
 *  successfully supplied to it (confirmed via `ai_tool_calls.file_context_read`
 *  for that exact run: `found: true`). `--ignore-whitespace` makes `git
 *  apply` compare context/removed lines ignoring leading/trailing
 *  whitespace differences (never touching added-line content, which is
 *  written verbatim), which is exactly the class of error this is — a
 *  real, otherwise-correct fix rejected only over whitespace it
 *  hallucinated while copying context. This tier is intentionally tried
 *  SECOND and only as a fallback (never first) so a genuine content
 *  mismatch — different code entirely, not just different indentation —
 *  still correctly fails at tier 1 in the normal case, and this fallback
 *  cannot mask that class of failure since tier 2 still requires every
 *  non-whitespace character to match exactly. Which tier actually applied
 *  is recorded in the returned `reason`/logs for auditability — this is
 *  never silent.
 */
export async function applyDiffToWorkdir(params: {
  workdir: string;
  diff: string;
}): Promise<{ applied: boolean; reason: string | null }> {
  const patchFile = path.join(params.workdir, '..', `patch-${Date.now()}.diff`);
  // Root cause discovered via direct byte-level inspection of a real
  // AI-generated diff pulled straight out of Postgres (not a
  // terminal/psql copy-paste, which silently reintroduces a trailing
  // newline and masks this bug): the model's `diff` string frequently has
  // NO trailing newline after the final hunk line. `git apply` parses a
  // unified diff line-by-line and requires the last line of a hunk to be
  // newline-terminated to correctly recognize it as complete context —
  // without it, git's parser fails before context-matching even begins,
  // surfacing as "error: corrupt patch at line N" (exit 128) pointing at
  // the FINAL line of the hunk. This is a distinct failure mode from the
  // header-miscount bug `--recount` (above) fixes, and from a genuine
  // content/context mismatch (exit 1, "patch failed") — both of which
  // were previously conflated with this one under the same "corrupt
  // patch" symptom in earlier debugging sessions. Ensuring the file
  // written to disk always ends with exactly one trailing newline fixes
  // it unconditionally: a diff that already ends with '\n' is written
  // unchanged; a diff missing it gets exactly one appended.
  //
  // Also normalize `---`/`+++` headers to the conventional `a/`/`b/` form
  // (see diffParser.ts's normalizeUnifiedDiffHeaders doc comment) before
  // writing to disk, so `git apply`'s default `-p1` path-stripping always
  // operates on the format it expects regardless of what the model
  // actually emitted.
  const headerNormalizedDiff = normalizeUnifiedDiffHeaders(params.diff);
  const normalizedDiff = headerNormalizedDiff.endsWith('\n') ? headerNormalizedDiff : `${headerNormalizedDiff}\n`;
  await fsp.writeFile(patchFile, normalizedDiff, 'utf-8');

  const tryApply = async (
    extraFlags: string
  ): Promise<{ exitCode: number | null; stderr: string; stdout: string }> => {
    const check = await runSandboxedCommand({
      command: `git apply ${extraFlags}-C1 --recount --check "${patchFile}"`,
      cwd: params.workdir,
      timeoutMs: 30_000,
    });
    return check;
  };

  try {
    let usedFlags = '';
    let check = await tryApply('');
    if (check.exitCode !== 0) {
      // Tier 2 fallback: only whitespace-related mismatches (e.g. a
      // hallucinated indentation level in otherwise-correct context/removed
      // lines) are tolerated here — a genuine content mismatch still fails
      // this tier identically, since every non-whitespace character must
      // still match exactly.
      const fallback = await tryApply('--ignore-whitespace ');
      if (fallback.exitCode === 0) {
        usedFlags = '--ignore-whitespace ';
        check = fallback;
        logger.warn(
          { workdir: params.workdir },
          'Strict git apply --check failed; patch applied only after falling back to --ignore-whitespace (hunk content matched exactly except for whitespace/indentation)'
        );
      }
    }

    if (check.exitCode !== 0) {
      return {
        applied: false,
        reason: `Patch does not apply cleanly to the checked-out tree even with --ignore-whitespace fallback (git apply --check exit=${check.exitCode}): ${check.stderr || check.stdout}`,
      };
    }

    const apply = await runSandboxedCommand({
      command: `git apply ${usedFlags}-C1 --recount "${patchFile}"`,
      cwd: params.workdir,
      timeoutMs: 30_000,
    });
    if (apply.exitCode !== 0) {
      return {
        applied: false,
        reason: `git apply failed after a successful --check (exit=${apply.exitCode}): ${apply.stderr || apply.stdout}`,
      };
    }

    return {
      applied: true,
      reason: usedFlags ? 'Applied via --ignore-whitespace fallback tier (see logs).' : null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new UpstreamServiceError('sandbox-apply-diff', message);
  } finally {
    await fsp.rm(patchFile, { force: true });
  }
}

/** Recursively copies a directory tree, excluding VCS/dependency noise. */
export async function copyRepoSnapshot(sourceDir: string, destDir: string): Promise<void> {
  await fsp.mkdir(destDir, { recursive: true });
  await fsp.cp(sourceDir, destDir, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src);
      return base !== '.git' && base !== 'node_modules';
    },
  });
}
