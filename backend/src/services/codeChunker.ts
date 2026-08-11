import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';

import { logger } from '../utils/logger.js';

/**
 * Repository Intelligence / RAG — code chunking.
 *
 * Splits a repository snapshot on disk into bounded, embeddable "chunks"
 * (one chunk per reasonably-sized file, or per top-level function/class for
 * larger brace-language files) that get embedded via OpenAI and stored in
 * `code_chunks` (pgvector) for later semantic retrieval by the GenAI
 * remediation agent.
 *
 * Deliberately reuses the SAME iterative stack-based DFS pattern as
 * `ingestionService.ts`'s `walkRepositoryTreeDFS` (a real, auditable DSA
 * choice — not a library call) rather than importing across module
 * boundaries, since the ignore-lists/extension-lists here are chunking-
 * specific (e.g. much stricter per-file size cap, since chunk content goes
 * directly into an LLM embedding call).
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
  'generated',
]);

// Chunking only applies to source-code-ish text files — binary/lockfiles/
// media are skipped entirely (they carry no useful semantic content for
// code-intelligence retrieval).
const CHUNKABLE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.rb', '.go', '.rs', '.java', '.kt', '.c', '.h', '.cc', '.cpp', '.hpp',
  '.cs', '.php', '.swift', '.proto', '.sql',
]);

// Hard cap on a single chunk's character length, kept conservative relative
// to the embedding model's token limit (text-embedding-3-small: 8191
// tokens; ~4 chars/token in typical source code gives ample headroom).
const MAX_CHUNK_CHARS = 6000;
// Files larger than this are still walked for chunk *splitting* by function,
// but the raw file is never embedded as a single chunk.
const MAX_WHOLE_FILE_CHARS = MAX_CHUNK_CHARS;
const MAX_FILE_BYTES_TO_READ = 1 * 1024 * 1024; // 1 MB safety cap per file

export interface CodeChunk {
  filePath: string; // repo-root-relative, forward-slash separated
  symbolName: string | null;
  symbolKind: 'function' | 'class' | 'method' | 'file' | 'module';
  startLine: number | null;
  endLine: number | null;
  content: string;
  contentHash: string;
}

function toForwardSlash(p: string): string {
  return p.split(path.sep).join('/');
}

function contentHash(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Signature-line heuristic + brace-depth tracking to split a brace-language
 * file into per-function chunks. Intentionally simple (mirrors the C++
 * engine's `function_spans.cpp` heuristic in spirit, reimplemented natively
 * in TS rather than shelling out to the engine, since this runs on the
 * Node side against files that may not even be part of the analysis-engine
 * scan target directory structure).
 */
function splitIntoFunctionChunks(content: string, filePath: string): CodeChunk[] {
  const lines = content.split('\n');
  const funcSigRe =
    /(?:function\s+(\w+)\s*\(|(?:public|private|protected|static|async|export)\s+[\w<>[\]]*\s*(\w+)\s*\([^)]*\)\s*\{?|(\w+)\s*[:=]\s*(?:async\s*)?\([^)]*\)\s*=>|(\w+)\s*\([^)]*\)\s*\{)/;
  const nonFunctionKeywords = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'else', 'do', 'try', 'finally', 'return',
  ]);

  interface Active {
    depth: number;
    name: string;
    startLine: number;
  }
  const active: Active[] = [];
  const chunks: CodeChunk[] = [];
  let depth = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;

    const match = funcSigRe.exec(line);
    if (match && line.includes('{')) {
      const name = match[1] || match[2] || match[3] || match[4];
      if (name && !nonFunctionKeywords.has(name)) {
        active.push({ depth, name, startLine: lineNo });
      }
    }

    for (const ch of line) {
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        for (let j = active.length - 1; j >= 0; j -= 1) {
          if (active[j].depth === depth) {
            const span = active[j];
            const body = lines.slice(span.startLine - 1, lineNo).join('\n');
            if (body.trim().length > 0) {
              chunks.push({
                filePath,
                symbolName: span.name,
                symbolKind: 'function',
                startLine: span.startLine,
                endLine: lineNo,
                content: body.slice(0, MAX_CHUNK_CHARS),
                contentHash: contentHash(body.slice(0, MAX_CHUNK_CHARS)),
              });
            }
            active.splice(j, 1);
          }
        }
      }
    }
  }

  return chunks;
}

/**
 * Walks `rootDir` with an explicit stack-based DFS and produces one or more
 * `CodeChunk`s per chunkable file:
 *  - Small files (<= MAX_WHOLE_FILE_CHARS) become a single `file`-kind chunk.
 *  - Larger brace-language files are split into per-function chunks via
 *    `splitIntoFunctionChunks` (falls back to a single truncated `file`
 *    chunk if no functions are detected, e.g. a large config/data file).
 */
export async function chunkRepository(rootDir: string): Promise<CodeChunk[]> {
  const chunks: CodeChunk[] = [];
  const stack: string[] = [rootDir];

  while (stack.length > 0) {
    const currentDir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      logger.warn({ err, currentDir }, 'Failed to read directory during chunking walk, skipping');
      continue;
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (DIRECTORY_IGNORE_LIST.has(entry.name) || entry.name === '.git') continue;
        stack.push(path.join(currentDir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (!CHUNKABLE_EXTENSIONS.has(ext)) continue;

      const fullPath = path.join(currentDir, entry.name);
      const relativePath = toForwardSlash(path.relative(rootDir, fullPath));

      try {
        const stat = await fsp.stat(fullPath);
        if (stat.size === 0 || stat.size > MAX_FILE_BYTES_TO_READ) continue;

        const content = await fsp.readFile(fullPath, 'utf-8');
        if (content.trim().length === 0) continue;

        if (content.length <= MAX_WHOLE_FILE_CHARS) {
          chunks.push({
            filePath: relativePath,
            symbolName: null,
            symbolKind: 'file',
            startLine: 1,
            endLine: content.split('\n').length,
            content,
            contentHash: contentHash(content),
          });
          continue;
        }

        const functionChunks = splitIntoFunctionChunks(content, relativePath);
        if (functionChunks.length > 0) {
          chunks.push(...functionChunks);
        } else {
          // No detected functions (e.g. a large JSON/SQL/config file) —
          // fall back to a single truncated chunk rather than dropping the
          // file's content from the intelligence index entirely.
          const truncated = content.slice(0, MAX_CHUNK_CHARS);
          chunks.push({
            filePath: relativePath,
            symbolName: null,
            symbolKind: 'file',
            startLine: 1,
            endLine: truncated.split('\n').length,
            content: truncated,
            contentHash: contentHash(truncated),
          });
        }
      } catch (err) {
        logger.debug({ err, fullPath }, 'Skipping unreadable file during chunking walk');
      }
    }
  }

  return chunks;
}
