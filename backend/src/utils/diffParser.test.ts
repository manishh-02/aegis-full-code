import { describe, it, expect } from 'vitest';
import { parseUnifiedDiff, applyHunksToContent, applyFileDiff, normalizeUnifiedDiffHeaders } from './diffParser.js';

describe('parseUnifiedDiff', () => {
  it('parses a single-file, single-hunk diff with context/add/remove lines', () => {
    const diff = [
      '--- a/src/example.ts',
      '+++ b/src/example.ts',
      '@@ -1,4 +1,4 @@',
      ' function greet(name) {',
      '-  console.log("Hello " + name);',
      '+  console.log(`Hello ${name}`);',
      ' }',
      ' greet("world");',
    ].join('\n');

    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(1);
    expect(files[0].oldPath).toBe('src/example.ts');
    expect(files[0].newPath).toBe('src/example.ts');
    expect(files[0].isNewFile).toBe(false);
    expect(files[0].isDeletedFile).toBe(false);
    expect(files[0].hunks).toHaveLength(1);

    const hunk = files[0].hunks[0];
    expect(hunk.oldStart).toBe(1);
    expect(hunk.oldLines).toBe(4);
    expect(hunk.newStart).toBe(1);
    expect(hunk.newLines).toBe(4);
    expect(hunk.lines).toEqual([
      { type: 'context', text: 'function greet(name) {' },
      { type: 'remove', text: '  console.log("Hello " + name);' },
      { type: 'add', text: '  console.log(`Hello ${name}`);' },
      { type: 'context', text: '}' },
      { type: 'context', text: 'greet("world");' },
    ]);
  });

  it('marks a diff with /dev/null old path as a new file', () => {
    const diff = ['--- /dev/null', '+++ b/src/new.ts', '@@ -0,0 +1,2 @@', '+line one', '+line two'].join(
      '\n'
    );
    const files = parseUnifiedDiff(diff);
    expect(files[0].isNewFile).toBe(true);
    expect(files[0].oldPath).toBeNull();
    expect(files[0].newPath).toBe('src/new.ts');
  });

  it('marks a diff with /dev/null new path as a deleted file', () => {
    const diff = ['--- a/src/old.ts', '+++ /dev/null', '@@ -1,2 +0,0 @@', '-line one', '-line two'].join(
      '\n'
    );
    const files = parseUnifiedDiff(diff);
    expect(files[0].isDeletedFile).toBe(true);
    expect(files[0].newPath).toBeNull();
  });

  it('parses multiple files in a single diff blob', () => {
    const diff = [
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,1 +1,1 @@',
      '-old a',
      '+new a',
      '--- a/b.ts',
      '+++ b/b.ts',
      '@@ -1,1 +1,1 @@',
      '-old b',
      '+new b',
    ].join('\n');
    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(2);
    expect(files[0].oldPath).toBe('a.ts');
    expect(files[1].oldPath).toBe('b.ts');
  });

  it('skips leading "diff --git" and "index" lines some generators emit', () => {
    const diff = [
      'diff --git a/x.ts b/x.ts',
      'index 1234567..89abcde 100644',
      '--- a/x.ts',
      '+++ b/x.ts',
      '@@ -1,1 +1,1 @@',
      '-a',
      '+b',
    ].join('\n');
    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(1);
    expect(files[0].hunks[0].lines).toEqual([
      { type: 'remove', text: 'a' },
      { type: 'add', text: 'b' },
    ]);
  });

  it('returns an empty array for an empty diff', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });
});

describe('applyHunksToContent', () => {
  it('applies a single hunk that replaces one line in the middle of the file', () => {
    const original = 'line1\nline2\nline3\nline4';
    const hunks = [
      {
        oldStart: 2,
        oldLines: 1,
        newStart: 2,
        newLines: 1,
        lines: [{ type: 'remove' as const, text: 'line2' }, { type: 'add' as const, text: 'LINE2-CHANGED' }],
      },
    ];
    const result = applyHunksToContent(original, hunks);
    expect(result).toBe('line1\nLINE2-CHANGED\nline3\nline4');
  });

  it('applies multiple non-overlapping hunks in one file', () => {
    const original = 'a\nb\nc\nd\ne\nf';
    const hunks = [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: [{ type: 'remove' as const, text: 'a' }, { type: 'add' as const, text: 'A' }],
      },
      {
        oldStart: 5,
        oldLines: 1,
        newStart: 5,
        newLines: 1,
        lines: [{ type: 'remove' as const, text: 'e' }, { type: 'add' as const, text: 'E' }],
      },
    ];
    const result = applyHunksToContent(original, hunks);
    expect(result).toBe('A\nb\nc\nd\nE\nf');
  });

  it('handles a pure-addition hunk (insertion with no removals)', () => {
    const original = 'a\nb\nc';
    const hunks = [
      {
        oldStart: 2,
        oldLines: 0,
        newStart: 2,
        newLines: 1,
        lines: [{ type: 'add' as const, text: 'INSERTED' }],
      },
    ];
    const result = applyHunksToContent(original, hunks);
    expect(result).toBe('a\nINSERTED\nb\nc');
  });

  it('handles a pure-deletion hunk (removal with no additions)', () => {
    const original = 'a\nb\nc';
    const hunks = [
      {
        oldStart: 2,
        oldLines: 1,
        newStart: 1,
        newLines: 0,
        lines: [{ type: 'remove' as const, text: 'b' }],
      },
    ];
    const result = applyHunksToContent(original, hunks);
    expect(result).toBe('a\nc');
  });

  it('returns the original content unchanged when there are no hunks', () => {
    expect(applyHunksToContent('unchanged content', [])).toBe('unchanged content');
  });

  /**
   * Regression for a real, live end-to-end bug found while testing against
   * github.com/manishh-02/newww: the AI-generated hunk header declared
   * `oldStart: 10`, but the hunk's actual context/removed lines
   * ("int* arr = new int[5];" etc.) really occur at line 5 of the file —
   * the same LLM header-miscounting failure mode already handled on the
   * validation-sandbox path via `git apply --recount`. Blindly trusting
   * `oldStart` here spliced the hunk's add/remove lines at the wrong
   * offset, producing corrupted output (a duplicated declaration and a
   * dangling unmatched brace) that was NOT caught until inspecting the
   * real GitHub PR content this pipeline pushed. This test locks in the
   * fix: `applyHunksToContent` must locate each hunk by verifying its
   * actual pre-image content against the file, not by trusting a
   * possibly-wrong header line number.
   */
  it('locates a hunk by content when its header oldStart is wrong (LLM miscounting)', () => {
    const original = [
      '#include <iostream>',
      '#include <cstring>',
      '',
      'int main() {',
      '    int* arr = new int[5];',
      '',
      '    for (int i = 0; i <= 5; i++) {',
      '        arr[i] = i;',
      '    }',
      '',
      '    char src[] = "This string is too long";',
      '    char dest[5];',
      '',
      '    strcpy(dest, src);',
      '',
      '    delete[] arr;',
      '',
      '    return 0;',
      '}',
    ].join('\n');

    // Header claims the hunk starts at line 10, but its actual
    // context/removed lines really start at line 5 -- a miscounted header.
    const hunks = [
      {
        oldStart: 10,
        oldLines: 7,
        newStart: 10,
        newLines: 7,
        lines: [
          { type: 'context' as const, text: '    int* arr = new int[5];' },
          { type: 'context' as const, text: '' },
          { type: 'context' as const, text: '    for (int i = 0; i <= 5; i++) {' },
          { type: 'context' as const, text: '        arr[i] = i;' },
          { type: 'context' as const, text: '    }' },
          { type: 'context' as const, text: '' },
          { type: 'remove' as const, text: '    char src[] = "This string is too long";' },
          { type: 'remove' as const, text: '    char dest[5];' },
          { type: 'remove' as const, text: '' },
          { type: 'remove' as const, text: '    strcpy(dest, src);' },
          { type: 'add' as const, text: '    std::string src = "This string is too long";' },
          { type: 'add' as const, text: '    std::string dest = src;' },
        ],
      },
    ];

    const result = applyHunksToContent(original, hunks);
    // No duplicated "int* arr" declaration, no leftover strcpy, and the
    // trailing "delete[] arr; ... return 0; }" tail is preserved intact.
    expect(result).not.toContain('strcpy(');
    expect((result.match(/int\* arr = new int\[5\];/g) ?? []).length).toBe(1);
    expect(result).toContain('std::string src = "This string is too long";');
    expect(result).toContain('    delete[] arr;');
    expect(result).toContain('    return 0;');
    expect(result.trim().endsWith('}')).toBe(true);
  });

  it('throws instead of silently corrupting when a hunk cannot be matched anywhere in the file', () => {
    const original = 'line1\nline2\nline3';
    const hunks = [
      {
        oldStart: 2,
        oldLines: 1,
        newStart: 2,
        newLines: 1,
        lines: [
          { type: 'remove' as const, text: 'this line does not exist in the file' },
          { type: 'add' as const, text: 'replacement' },
        ],
      },
    ];
    expect(() => applyHunksToContent(original, hunks)).toThrow(/Could not locate a matching position/);
  });
});

describe('applyFileDiff', () => {
  it('returns null for a deleted file regardless of hunk content', () => {
    const fileDiff = {
      oldPath: 'x.ts',
      newPath: null,
      isNewFile: false,
      isDeletedFile: true,
      hunks: [],
    };
    expect(applyFileDiff(fileDiff, 'some content')).toBeNull();
  });

  it('treats null currentContent as an empty base for a new file', () => {
    const fileDiff = {
      oldPath: null,
      newPath: 'new.ts',
      isNewFile: true,
      isDeletedFile: false,
      hunks: [
        {
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: 2,
          lines: [
            { type: 'add' as const, text: 'export const x = 1;' },
            { type: 'add' as const, text: 'export const y = 2;' },
          ],
        },
      ],
    };
    const result = applyFileDiff(fileDiff, null);
    expect(result).toBe('export const x = 1;\nexport const y = 2;');
  });

  it('round-trips a real parseUnifiedDiff() -> applyFileDiff() pipeline', () => {
    const original = 'function add(a, b) {\n  return a + b;\n}\n';
    const diff = [
      '--- a/math.ts',
      '+++ b/math.ts',
      '@@ -1,3 +1,3 @@',
      ' function add(a, b) {',
      '-  return a + b;',
      '+  return a + b; // fixed overflow check',
      ' }',
    ].join('\n');
    const [fileDiff] = parseUnifiedDiff(diff);
    const patched = applyFileDiff(fileDiff, original.replace(/\n$/, ''));
    expect(patched).toBe(
      'function add(a, b) {\n  return a + b; // fixed overflow check\n}'
    );
  });
});

/**
 * Regression tests for two real failed remediation patches found during a
 * live end-to-end run (a Python SQLi fix on
 * manuelz120/extremely-vulnerable-flask-app's `routes/signup.py`, and a
 * Nodegoat `ProfileDAO` complexity fix on `app/data/profile-dao.js`). Both
 * were confirmed via direct reproduction against copies of the exact
 * failing patches and files to fail `git apply`'s default `-p1` path
 * stripping because their `---`/`+++` headers either omitted the
 * conventional `a/`/`b/` prefix entirely, or applied it asymmetrically
 * (one side prefixed, one not) — see the doc comment on
 * normalizeUnifiedDiffHeaders for the full root-cause writeup and
 * sandboxRunner.ts's applyDiffToWorkdir for where this is actually wired
 * in ahead of the real `git apply` invocation.
 */
describe('normalizeUnifiedDiffHeaders', () => {
  it('adds the missing a/ and b/ prefixes when a diff omits them on both sides (real Python SQLi patch header)', () => {
    const diff = ['--- routes/signup.py', '+++ routes/signup.py', '@@ -13,9 +13,9 @@', ' unchanged'].join('\n');
    const result = normalizeUnifiedDiffHeaders(diff);
    expect(result).toContain('--- a/routes/signup.py');
    expect(result).toContain('+++ b/routes/signup.py');
  });

  it('corrects an asymmetric a//b/ prefix (real Nodegoat ProfileDAO patch header: old path unprefixed, new path b/-prefixed)', () => {
    const diff = [
      '--- app/data/profile-dao.js',
      '+++ b/app/data/profile-dao.js',
      '@@ -45,24 +45,15 @@',
      ' unchanged',
    ].join('\n');
    const result = normalizeUnifiedDiffHeaders(diff);
    expect(result).toContain('--- a/app/data/profile-dao.js');
    expect(result).toContain('+++ b/app/data/profile-dao.js');
  });

  it('leaves an already-conventional a//b/-prefixed diff unchanged in content (idempotent)', () => {
    const diff = ['--- a/src/x.ts', '+++ b/src/x.ts', '@@ -1,1 +1,1 @@', '-old', '+new'].join('\n');
    expect(normalizeUnifiedDiffHeaders(diff)).toBe(diff);
  });

  it('preserves /dev/null markers for new-file and deleted-file diffs untouched', () => {
    const newFileDiff = ['--- /dev/null', '+++ b/src/new.ts', '@@ -0,0 +1,1 @@', '+line'].join('\n');
    expect(normalizeUnifiedDiffHeaders(newFileDiff)).toBe(newFileDiff);

    const deletedFileDiff = ['--- a/src/old.ts', '+++ /dev/null', '@@ -1,1 +0,0 @@', '-line'].join('\n');
    expect(normalizeUnifiedDiffHeaders(deletedFileDiff)).toBe(deletedFileDiff);
  });

  it('normalizes headers for multiple files within a single diff blob independently', () => {
    const diff = [
      '--- a.ts',
      '+++ a.ts',
      '@@ -1,1 +1,1 @@',
      '-old a',
      '+new a',
      '--- b/b.ts',
      '+++ b.ts',
      '@@ -1,1 +1,1 @@',
      '-old b',
      '+new b',
    ].join('\n');
    const result = normalizeUnifiedDiffHeaders(diff);
    const lines = result.split('\n');
    expect(lines[0]).toBe('--- a/a.ts');
    expect(lines[1]).toBe('+++ b/a.ts');
    expect(lines[5]).toBe('--- a/b.ts');
    expect(lines[6]).toBe('+++ b/b.ts');
  });

  it('does not alter hunk body lines (context/add/remove content) while normalizing headers', () => {
    const diff = [
      '--- routes/signup.py',
      '+++ routes/signup.py',
      '@@ -13,2 +13,2 @@',
      "-SELECT id, code FROM t WHERE code = '{code}'",
      '+SELECT id, code FROM t WHERE code = :code',
    ].join('\n');
    const result = normalizeUnifiedDiffHeaders(diff);
    expect(result).toContain("-SELECT id, code FROM t WHERE code = '{code}'");
    expect(result).toContain('+SELECT id, code FROM t WHERE code = :code');
  });

  it('round-trips through parseUnifiedDiff correctly after normalization (paths still resolve to the bare relative path)', () => {
    const diff = ['--- routes/signup.py', '+++ routes/signup.py', '@@ -1,1 +1,1 @@', '-old', '+new'].join('\n');
    const normalized = normalizeUnifiedDiffHeaders(diff);
    const [fileDiff] = parseUnifiedDiff(normalized);
    expect(fileDiff.oldPath).toBe('routes/signup.py');
    expect(fileDiff.newPath).toBe('routes/signup.py');
  });
});
