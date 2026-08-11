import { query, withTransaction } from '../pool.js';
import { toPgVectorLiteral } from '../../services/embeddingClient.js';

/**
 * Repository helper for the `code_chunks` table (pgvector-backed repository
 * intelligence / RAG index). One row per embedded code chunk produced by
 * `codeChunker.ts`; `embedding` is a 1536-dim vector (text-embedding-3-small)
 * queried via HNSW cosine-similarity search for the GenAI remediation agent.
 */

export interface NewCodeChunkInput {
  repositoryId: string;
  scanId: string;
  filePath: string;
  symbolName: string | null;
  symbolKind: 'function' | 'class' | 'method' | 'file' | 'module';
  startLine: number | null;
  endLine: number | null;
  content: string;
  contentHash: string;
  embedding: number[];
}

/**
 * Bulk-inserts embedded chunks for one scan inside a single transaction.
 * Uses `ON CONFLICT (repository_id, content_hash) DO UPDATE` so re-scanning
 * an unchanged file (identical content hash) simply refreshes `scan_id`/
 * `metadata` instead of accumulating duplicate rows across every scan —
 * `code_chunks` models "current known content of this repository", not a
 * per-scan history table (unlike `findings`, which intentionally is
 * per-scan).
 */
export async function upsertCodeChunks(chunks: NewCodeChunkInput[]): Promise<number> {
  if (chunks.length === 0) return 0;

  return withTransaction(async (client) => {
    let count = 0;
    for (const chunk of chunks) {
      await client.query(
        `INSERT INTO code_chunks
           (repository_id, scan_id, file_path, symbol_name, symbol_kind, start_line, end_line,
            content, content_hash, embedding)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::vector)
         ON CONFLICT (repository_id, content_hash) DO UPDATE SET
           scan_id = EXCLUDED.scan_id,
           file_path = EXCLUDED.file_path,
           symbol_name = EXCLUDED.symbol_name,
           symbol_kind = EXCLUDED.symbol_kind,
           start_line = EXCLUDED.start_line,
           end_line = EXCLUDED.end_line,
           embedding = EXCLUDED.embedding`,
        [
          chunk.repositoryId,
          chunk.scanId,
          chunk.filePath,
          chunk.symbolName,
          chunk.symbolKind,
          chunk.startLine,
          chunk.endLine,
          chunk.content,
          chunk.contentHash,
          toPgVectorLiteral(chunk.embedding),
        ]
      );
      count += 1;
    }
    return count;
  });
}

export interface SimilarCodeChunk {
  id: string;
  filePath: string;
  symbolName: string | null;
  symbolKind: string;
  startLine: number | null;
  endLine: number | null;
  content: string;
  distance: number;
}

interface SimilarChunkRow {
  id: string;
  file_path: string;
  symbol_name: string | null;
  symbol_kind: string;
  start_line: number | null;
  end_line: number | null;
  content: string;
  distance: number;
}

/**
 * Semantic (cosine-distance) nearest-neighbor search over a repository's
 * code chunks — the actual "R" in RAG, consumed by the (not-yet-built)
 * GenAI remediation agent to pull relevant surrounding code/context for a
 * given finding before generating a patch.
 */
export async function findSimilarCodeChunks(
  repositoryId: string,
  queryEmbedding: number[],
  limit = 8
): Promise<SimilarCodeChunk[]> {
  const result = await query<SimilarChunkRow>(
    `SELECT id, file_path, symbol_name, symbol_kind, start_line, end_line, content,
            embedding <=> $2::vector AS distance
     FROM code_chunks
     WHERE repository_id = $1 AND embedding IS NOT NULL
     ORDER BY embedding <=> $2::vector
     LIMIT $3`,
    [repositoryId, toPgVectorLiteral(queryEmbedding), limit]
  );
  return result.rows.map((row) => ({
    id: row.id,
    filePath: row.file_path,
    symbolName: row.symbol_name,
    symbolKind: row.symbol_kind,
    startLine: row.start_line,
    endLine: row.end_line,
    content: row.content,
    distance: Number(row.distance),
  }));
}

export async function countCodeChunksForRepository(repositoryId: string): Promise<number> {
  const result = await query<{ count: string }>(
    'SELECT COUNT(*)::text AS count FROM code_chunks WHERE repository_id = $1',
    [repositoryId]
  );
  return Number(result.rows[0]?.count ?? 0);
}
