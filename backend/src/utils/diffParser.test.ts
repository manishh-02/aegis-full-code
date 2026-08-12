import { describe, it, expect } from 'vitest';
import { parseUnifiedDiff, applyHunksToContent, applyFileDiff } from './diffParser.js';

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
