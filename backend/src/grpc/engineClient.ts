import path from 'path';
import { fileURLToPath } from 'url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';

import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { UpstreamServiceError } from '../utils/errors.js';
import type { FindingCategory, FindingSeverity } from '../types/domain.js';

/**
 * gRPC client for the C++ AEGIS Analysis Engine.
 *
 * Loads `engine/proto/analysis.proto` directly at runtime via
 * `@grpc/proto-loader` — this is the SAME .proto file the C++ server's
 * CMake-driven protoc codegen consumes (see engine/CMakeLists.txt), so
 * there is a single source of truth for the RPC contract. Never duplicate
 * this file into the backend.
 *
 * See docs/DECISIONS.md for why `AnalyzeRepository` takes a local
 * filesystem `repo_path` rather than streaming file bytes inline.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// backend/src/grpc -> backend/src -> backend -> repo root -> engine/proto
const PROTO_PATH = path.join(__dirname, '..', '..', '..', 'engine', 'proto', 'analysis.proto');

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
  keepCase: false, // camelCase field names on the JS side (fileCount, not file_count)
  longs: String, // int64 fields (uptime_seconds) come back as strings, avoiding BigInt/Long
  enums: String, // enum fields come back as their string name (e.g. "FINDING_SEVERITY_HIGH")
  defaults: true,
  oneofs: true,
});

const grpcObject = grpc.loadPackageDefinition(packageDefinition) as unknown as {
  aegis: { engine: { v1: { AnalysisEngine: grpc.ServiceClientConstructor } } };
};
const AnalysisEngineClient = grpcObject.aegis.engine.v1.AnalysisEngine;

// Lazy singleton: one long-lived channel, reused across calls. The engine
// and backend are trusted co-located processes (see docs/DECISIONS.md), so
// an insecure channel is a deliberate choice here — revisit only if the
// engine is ever deployed across an untrusted network boundary.
let client: grpc.Client | null = null;

function getClient(): grpc.Client {
  if (!client) {
    const target = `${config.ENGINE_GRPC_HOST}:${config.ENGINE_GRPC_PORT}`;
    client = new AnalysisEngineClient(target, grpc.credentials.createInsecure(), {
      'grpc.max_receive_message_length': config.ENGINE_GRPC_MAX_MESSAGE_MB * 1024 * 1024,
      'grpc.max_send_message_length': config.ENGINE_GRPC_MAX_MESSAGE_MB * 1024 * 1024,
    });
    logger.info({ target }, 'gRPC engine client created (lazy singleton)');
  }
  return client;
}

function callDeadline(): grpc.Metadata | Date {
  return new Date(Date.now() + config.ENGINE_REQUEST_TIMEOUT_MS);
}

export interface EngineHealthCheckResult {
  ok: boolean;
  engineVersion: string;
  uptimeSeconds: number;
}

/**
 * Liveness/readiness probe. NEVER throws — an unreachable engine IS the
 * correctly-reported "down" state. Used by /api/system/status, which must
 * never crash the whole status endpoint just because the engine happens to
 * be down.
 */
export async function checkEngineHealth(): Promise<EngineHealthCheckResult> {
  return new Promise((resolve) => {
    const grpcClient = getClient() as unknown as {
      HealthCheck: (
        request: Record<string, never>,
        options: { deadline: grpc.Metadata | Date },
        callback: (err: grpc.ServiceError | null, response: Record<string, unknown>) => void
      ) => void;
    };
    grpcClient.HealthCheck({}, { deadline: callDeadline() }, (err, response) => {
      if (err) {
        logger.warn({ err: err.message, code: err.code }, 'Engine HealthCheck RPC failed');
        resolve({ ok: false, engineVersion: '', uptimeSeconds: 0 });
        return;
      }
      resolve({
        ok: Boolean(response.ok),
        engineVersion: String(response.engineVersion ?? ''),
        uptimeSeconds: Number(response.uptimeSeconds ?? 0),
      });
    });
  });
}

// Raw* interfaces mirror the wire shape (proto-loader's camelCase JS
// output); Engine* interfaces are the normalized/typed exports consumed by
// the rest of the backend.
interface RawFinding {
  ruleId: string;
  category: string;
  severity: string;
  title: string;
  description: string;
  filePath: string;
  startLine: number;
  endLine: number;
  cwe: string;
  confidence: number;
  fingerprint: string;
  snippet: string;
}
interface RawDependencyEdge {
  from: string;
  to: string;
}
interface RawCallEdge {
  caller: string;
  callee: string;
}
interface RawDependencyCycle {
  files: string[];
}
interface RawAnalyzeRepositoryResponse {
  engineVersion: string;
  fileCount: number;
  functionCount: number;
  classCount: number;
  durationMs: number;
  dependencyGraph: RawDependencyEdge[];
  callGraph: RawCallEdge[];
  circularDependencies: RawDependencyCycle[];
  findings: RawFinding[];
}

export interface EngineFinding {
  ruleId: string;
  category: FindingCategory;
  severity: FindingSeverity;
  title: string;
  description: string;
  filePath: string;
  startLine: number;
  endLine: number;
  cwe: string | null;
  confidence: number;
  /**
   * The engine's own FNV-1a-based fingerprint. Deliberately NOT threaded
   * into the backend's `findings.fingerprint` column (see
   * docs/DECISIONS.md) — exposed here for potential future consumers.
   */
  fingerprint: string;
  snippet: string;
}

export interface EngineAnalysisResult {
  engineVersion: string;
  fileCount: number;
  functionCount: number;
  classCount: number;
  durationMs: number;
  dependencyGraph: RawDependencyEdge[];
  callGraph: RawCallEdge[];
  circularDependencies: string[][];
  findings: EngineFinding[];
}

const CATEGORY_MAP: Record<string, FindingCategory> = {
  FINDING_CATEGORY_SECURITY: 'security',
  FINDING_CATEGORY_COMPLEXITY: 'complexity',
  FINDING_CATEGORY_ARCHITECTURE: 'architecture',
};
const SEVERITY_MAP: Record<string, FindingSeverity> = {
  FINDING_SEVERITY_CRITICAL: 'critical',
  FINDING_SEVERITY_HIGH: 'high',
  FINDING_SEVERITY_MEDIUM: 'medium',
  FINDING_SEVERITY_LOW: 'low',
  FINDING_SEVERITY_INFO: 'info',
};

function mapCategory(raw: string): FindingCategory {
  const mapped = CATEGORY_MAP[raw];
  if (!mapped) throw new Error(`Unknown Finding category from engine: '${raw}'`);
  return mapped;
}
function mapSeverity(raw: string): FindingSeverity {
  const mapped = SEVERITY_MAP[raw];
  if (!mapped) throw new Error(`Unknown Finding severity from engine: '${raw}'`);
  return mapped;
}

/**
 * Runs a full analysis of a repository snapshot already extracted to local
 * disk at `repoPath` (see docs/DECISIONS.md for why this is a path, not
 * inline bytes). ALWAYS rejects on any RPC failure (wrapped in
 * UpstreamServiceError) — an analysis job failing must propagate loudly so
 * the BullMQ worker can mark the scan stage `failed` and let retry logic
 * work, never silently return an empty/partial result.
 */
export async function analyzeRepository(params: {
  scanId: string;
  repositoryId: string;
  repoPath: string;
}): Promise<EngineAnalysisResult> {
  const raw = await new Promise<RawAnalyzeRepositoryResponse>((resolve, reject) => {
    const grpcClient = getClient() as unknown as {
      AnalyzeRepository: (
        request: { scanId: string; repositoryId: string; repoPath: string },
        options: { deadline: grpc.Metadata | Date },
        callback: (err: grpc.ServiceError | null, response: RawAnalyzeRepositoryResponse) => void
      ) => void;
    };
    grpcClient.AnalyzeRepository(
      { scanId: params.scanId, repositoryId: params.repositoryId, repoPath: params.repoPath },
      { deadline: callDeadline() },
      (err, response) => {
        if (err) {
          reject(
            new UpstreamServiceError(
              'aegis-analysis-engine',
              `AnalyzeRepository RPC failed (code=${err.code}): ${err.message}`,
              { grpcCode: err.code, grpcDetails: err.details }
            )
          );
          return;
        }
        resolve(response);
      }
    );
  });

  return {
    engineVersion: raw.engineVersion,
    fileCount: raw.fileCount,
    functionCount: raw.functionCount,
    classCount: raw.classCount,
    durationMs: raw.durationMs,
    dependencyGraph: raw.dependencyGraph ?? [],
    callGraph: raw.callGraph ?? [],
    circularDependencies: (raw.circularDependencies ?? []).map((c) => c.files),
    findings: (raw.findings ?? []).map((f) => ({
      ruleId: f.ruleId,
      category: mapCategory(f.category),
      severity: mapSeverity(f.severity),
      title: f.title,
      description: f.description,
      filePath: f.filePath,
      startLine: f.startLine,
      endLine: f.endLine,
      cwe: f.cwe || null,
      confidence: f.confidence,
      fingerprint: f.fingerprint,
      snippet: f.snippet,
    })),
  };
}

/** Closes the underlying gRPC channel. Call on process shutdown. */
export function closeEngineClient(): void {
  if (client) {
    client.close();
    client = null;
  }
}
