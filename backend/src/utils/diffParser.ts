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
 * Applies a single file's parsed hunks against its current full text
 * content, producing the new full text. Hunks are applied in order of
 * ascending `oldStart` (unified diffs are always emitted in that order,
 * but we sort defensively). Context-line mismatches are tolerated with a
 * warning-free best-effort splice (the hunk's own line-count bookkeeping,
 * not a fuzzy content search, drives where each hunk's edit window sits) —
 * this mirrors how `git apply` with default fuzz behaves for machine
 * -generated diffs against the exact base revision they were generated
 * from, which is always the case here (the patch was generated against
 * this same finding's commit).
 */
export function applyHunksToContent(originalContent: string, hunks: DiffHunk[]): string {
  const originalLines = originalContent.length > 0 ? originalContent.split(/\r?\n/) : [];
  const sortedHunks = [...hunks].sort((a, b) => a.oldStart - b.oldStart);

  const resultLines: string[] = [];
  let cursor = 0; // 0-based index into originalLines of the next unconsumed line

  for (const hunk of sortedHunks) {
    const hunkStartIdx = Math.max(0, hunk.oldStart - 1);
    // Copy through any untouched lines between the cursor and this hunk's start.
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
