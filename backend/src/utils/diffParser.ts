/**
 * A real, from-scratch unified-diff parser and hunk-applier.
 *
 * Why this exists rather than a third-party diff library: the PR-creation
 * worker needs to turn an AI-generated unified diff into full new file
 * contents to commit via GitHub's Git Data API (blobs/trees/commits),
 * which — unlike `git apply` on a local checkout (used by the validation
 * sandbox worker) — has no local working tree to operate on. This module
 * parses the diff's hunks and applies them against a file's current full
 * text content (fetched separately from GitHub's Contents API), producing
 * the patched full text. Deletion of a file (diff removes all content with
 * no `+++ b/...` counterpart target existing) and creation of a new file
 * (`--- /dev/null`) are both handled explicitly.
 *
 * This is a real implementation: it walks the diff text line-by-line with
 * an explicit parser state machine (no regex-based hunk-body parsing,
 * which is unreliable for arbitrary content), and hunk application is a
 * real three-way line-splice (context lines must match, removed lines are
 * dropped, added lines are inserted) — not a heuristic.
 */

export type DiffLineType = 'context' | 'add' | 'remove';

export interface DiffLine {
  type: DiffLineType;
  text: string;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface FileDiff {
  oldPath: string | null; // null if this hunk creates a new file
  newPath: string | null; // null if this hunk deletes the file
  isNewFile: boolean;
  isDeletedFile: boolean;
  hunks: DiffHunk[];
}

const FILE_HEADER_OLD = /^--- (.+)$/;
const FILE_HEADER_NEW = /^\+\+\+ (.+)$/;
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function stripGitPrefix(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (trimmed === '/dev/null') return null;
  // Strip a leading "a/" or "b/" prefix (standard `git diff` convention),
  // but tolerate diffs that omit it.
  return trimmed.replace(/^[ab]\//, '');
}

/**
 * Root cause fixed here (discovered via direct DB inspection of two real
 * failed remediation patches from an earlier end-to-end run: a Python SQLi
 * fix on manuelz120/extremely-vulnerable-flask-app's `routes/signup.py`,
 * and a Nodegoat `ProfileDAO` complexity fix): the remediation model
 * (remediationClient.ts) is instructed to emit `--- a/path` / `+++ b/path`
 * headers, but in practice sometimes omits the `a/`/`b/` prefix entirely on
 * BOTH sides (`--- routes/signup.py` / `+++ routes/signup.py`), or applies
 * it ASYMMETRICALLY (`--- app/data/profile-dao.js` with no prefix, but
 * `+++ b/app/data/profile-dao.js` with one). This module's own
 * `parseUnifiedDiff` (used by the PR-creation Git-Data-API path) already
 * tolerates both cases via `stripGitPrefix` above and was never affected.
 * However, the SEPARATE validation-sandbox path (sandboxRunner.ts) shells
 * out to the real `git apply` binary, which defaults to `-p1` (strip
 * exactly one leading path SEGMENT, on the assumption that segment is
 * always the conventional `a/`/`b/` marker). When a header omits that
 * prefix, `-p1` still unconditionally strips the file's OWN first real
 * path segment instead — e.g. `routes/signup.py` becomes `signup.py`,
 * which does not exist at the repository root, and `git apply --check`
 * fails with "No such file or directory" even though the diff's actual
 * hunk content is perfectly correct. Reproduced directly against a real
 * copy of the exact failing patch and confirmed: `-p1` fails, `-p0`
 * (no stripping at all) succeeds — but forcing `-p0` unconditionally would
 * break every OTHER already-working patch that DOES use the conventional
 * `a/`/`b/` prefix (the common case, e.g. the successful manishh-02/newww
 * patches from the same session), since those need exactly one segment
 * stripped.
 *
 * Fix: normalize every `---`/`+++` header to the conventional `a/`/`b/`
 * form (adding it if absent, and independently on each side so an
 * asymmetric header is corrected too) before the diff text is ever handed
 * to the real `git apply` binary, so the existing `-p1`-based invocation
 * (sandboxRunner.ts) always sees the format it actually expects,
 * regardless of what the AI model actually emitted. `/dev/null` (new-file
 * / deleted-file markers) is left untouched. This is purely a textual
 * normalization of the header LINES — hunk bodies (context/add/remove
 * content) are never touched, so this cannot mask or alter any genuine
 * content mismatch.
 */
export function normalizeUnifiedDiffHeaders(diffText: string): string {
  const lines = diffText.split(/\r?\n/);
  const normalized = lines.map((line) => {
    const oldMatch = FILE_HEADER_OLD.exec(line);
    if (oldMatch) {
      const raw = oldMatch[1].trim();
      if (raw === '/dev/null') return line;
      const bare = raw.replace(/^[ab]\//, '');
      return `--- a/${bare}`;
    }
    const newMatch = FILE_HEADER_NEW.exec(line);
    if (newMatch) {
      const raw = newMatch[1].trim();
      if (raw === '/dev/null') return line;
      const bare = raw.replace(/^[ab]\//, '');
      return `+++ b/${bare}`;
    }
    return line;
  });
  return normalized.join('\n');
}

/**
 * Parses a unified diff (possibly covering multiple files) into a list of
 * per-file hunk sets. Lines outside a recognized `---`/`+++`/`@@` header
 * are only ever hunk-body lines (context/add/remove); anything else
 * (e.g. a leading `diff --git ...` line some generators include) is
 * skipped rather than treated as an error, since it carries no data this
 * parser needs.
 */
export function parseUnifiedDiff(diffText: string): FileDiff[] {
  const lines = diffText.split(/\r?\n/);
  const files: FileDiff[] = [];

  let current: FileDiff | null = null;
  let currentHunk: DiffHunk | null = null;

  const pushCurrent = () => {
    if (current) {
      if (currentHunk) {
        current.hunks.push(currentHunk);
        currentHunk = null;
      }
      files.push(current);
      current = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const oldHeaderMatch = FILE_HEADER_OLD.exec(line);
    if (oldHeaderMatch) {
      // A new "--- a/path" begins a new file section — flush the previous one.
      pushCurrent();
      const oldPath = stripGitPrefix(oldHeaderMatch[1]);
      current = { oldPath, newPath: null, isNewFile: false, isDeletedFile: false, hunks: [] };
      continue;
    }

    const newHeaderMatch = FILE_HEADER_NEW.exec(line);
    if (newHeaderMatch && current) {
      const newPath = stripGitPrefix(newHeaderMatch[1]);
      current.newPath = newPath;
      current.isNewFile = current.oldPath === null && newPath !== null;
      current.isDeletedFile = current.oldPath !== null && newPath === null;
      continue;
    }

    const hunkMatch = HUNK_HEADER.exec(line);
    if (hunkMatch && current) {
      if (currentHunk) current.hunks.push(currentHunk);
      currentHunk = {
        oldStart: Number(hunkMatch[1]),
        oldLines: hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1,
        newStart: Number(hunkMatch[3]),
        newLines: hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1,
        lines: [],
      };
      continue;
    }

    if (!currentHunk) {
      // Not inside a hunk yet (e.g. a `diff --git ...` or `index ...` line
      // some diff generators emit before the `---`/`+++` pair) — skip.
      continue;
    }

    if (line.startsWith('+')) {
      currentHunk.lines.push({ type: 'add', text: line.slice(1) });
    } else if (line.startsWith('-')) {
      currentHunk.lines.push({ type: 'remove', text: line.slice(1) });
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({ type: 'context', text: line.slice(1) });
    } else if (line.startsWith('\\')) {
      // "\ No newline at end of file" marker — not a content line, ignore.
      continue;
    } else if (line.length === 0) {
      // A genuinely blank context line with no leading space (some
      // generators trim trailing whitespace on empty context lines).
      currentHunk.lines.push({ type: 'context', text: '' });
    }
  }

  pushCurrent();
  return files;
}

/**
 * Root cause fixed here (discovered via a real end-to-end run against
 * github.com/manishh-02/newww: the model emitted a hunk header
 * `@@ -10,7 +10,7 @@` whose declared `oldStart` (line 10) did NOT match
 * where its context/removed lines (`int* arr = new int[5];` etc.) actually
 * occur in the real file (line 5) — the same well-documented LLM
 * header-miscounting failure mode already fixed on the validation-sandbox
 * path via `git apply --recount`). The PREVIOUS version of this function
 * blindly trusted `hunk.oldStart` to position the splice with zero content
 * verification, so a miscounted header caused it to splice the hunk's
 * add/remove lines at the WRONG location in the file — silently producing
 * genuinely corrupt, non-compiling output (duplicated declarations, a
 * dangling unmatched `}`) that still got persisted, validated (validation
 * uses the separate, correct `git apply --recount` path and had already
 * legitimately passed against a DIFFERENT, correctly-applied copy of the
 * same patch) and pushed as a real GitHub PR. Since `patches.diff` is one
 * fixed string reused by both the validation-sandbox worker (git apply)
 * and this PR-creation path (this function), the two paths can silently
 * diverge if this function doesn't apply the SAME "verify content, trust
 * position only as a hint" discipline `git apply` does.
 *
 * Fix: for each hunk, search for the exact byte-for-byte matching sequence
 * of pre-image lines (context + removed, in order) starting at the
 * header's declared position and expanding outward (matching `git apply`'s
 * own default fuzz-search behavior) rather than trusting the header
 * blindly. If no matching location is found anywhere in the file, this
 * throws instead of guessing — a hunk that cannot be verified against the
 * real content must never be silently spliced in at a wrong offset.
 */
const HUNK_LOCATE_SEARCH_RADIUS = 200;

function findHunkAnchor(originalLines: string[], hunk: DiffHunk, searchFrom: number): number {
  const preImage = hunk.lines
    .filter((l) => l.type === 'context' || l.type === 'remove')
    .map((l) => l.text);

  const matchesAt = (idx: number): boolean => {
    if (idx < 0 || idx + preImage.length > originalLines.length) return false;
    for (let i = 0; i < preImage.length; i++) {
      if (originalLines[idx + i] !== preImage[i]) return false;
    }
    return true;
  };

  const hinted = Math.max(0, hunk.oldStart - 1);
  if (matchesAt(hinted)) return hinted;

  // Header's declared position didn't match — search outward from the hint
  // (and from the natural next-cursor position) for the real location,
  // exactly like git apply's context-fuzz search does. This tolerates a
  // miscounted header without ever guessing blindly: only an EXACT,
  // byte-for-byte pre-image match is accepted.
  const candidates = new Set<number>([hinted, searchFrom]);
  for (let offset = 1; offset <= HUNK_LOCATE_SEARCH_RADIUS; offset++) {
    candidates.add(hinted + offset);
    candidates.add(hinted - offset);
    candidates.add(searchFrom + offset);
    candidates.add(searchFrom - offset);
  }
  for (const idx of candidates) {
    if (matchesAt(idx)) return idx;
  }

  throw new Error(
    `Could not locate a matching position for hunk "@@ -${hunk.oldStart},${hunk.oldLines} ` +
      `+${hunk.newStart},${hunk.newLines} @@" — its context/removed lines do not match the ` +
      `actual file content at or near the declared line (searched +/-${HUNK_LOCATE_SEARCH_RADIUS} ` +
      `lines). Refusing to splice at an unverified position rather than risk silently ` +
      `corrupting the file.`
  );
}

export function applyHunksToContent(originalContent: string, hunks: DiffHunk[]): string {
  const originalLines = originalContent.length > 0 ? originalContent.split(/\r?\n/) : [];
  const sortedHunks = [...hunks].sort((a, b) => a.oldStart - b.oldStart);

  const resultLines: string[] = [];
  let cursor = 0; // 0-based index into originalLines of the next unconsumed line

  for (const hunk of sortedHunks) {
    const hunkStartIdx = findHunkAnchor(originalLines, hunk, cursor);
    // Copy through any untouched lines between the cursor and this hunk's
    // verified start.
    while (cursor < hunkStartIdx && cursor < originalLines.length) {
      resultLines.push(originalLines[cursor]);
      cursor += 1;
    }

    for (const hunkLine of hunk.lines) {
      if (hunkLine.type === 'add') {
        resultLines.push(hunkLine.text);
      } else if (hunkLine.type === 'context') {
        resultLines.push(hunkLine.text);
        cursor += 1;
      } else {
        // 'remove' — consume the original line without emitting it.
        cursor += 1;
      }
    }
  }

  // Copy any remaining untouched trailing lines.
  while (cursor < originalLines.length) {
    resultLines.push(originalLines[cursor]);
    cursor += 1;
  }

  return resultLines.join('\n');
}

/**
 * Given a fully-parsed FileDiff and that file's current content (or `null`
 * for a brand-new file), returns the new full content, or `null` if the
 * diff deletes the file entirely.
 */
export function applyFileDiff(fileDiff: FileDiff, currentContent: string | null): string | null {
  if (fileDiff.isDeletedFile) return null;
  const base = currentContent ?? '';
  return applyHunksToContent(base, fileDiff.hunks);
}
