// Core domain types shared with the backend REST/WebSocket API contract.
// Kept in sync with backend/src/types/domain.ts

export type UUID = string;

export interface User {
  id: UUID;
  email: string;
  name: string;
  avatarUrl: string | null;
  role: 'admin' | 'member' | 'viewer';
  githubLogin: string | null;
  createdAt: string;
}

/**
 * Per-repository configuration for the automatic remediation pipeline
 * (EMBEDDING -> AI_REMEDIATION -> VALIDATION -> PR_CREATION hand-off run
 * without any manual click). These settings cap and filter what the
 * automatic pipeline is allowed to touch. Manual per-finding remediation
 * always remains available regardless of these settings.
 */
export interface AutoRemediationSettings {
  autoRemediate: boolean;
  autoRemediateMinSeverity: FindingSeverity;
  autoRemediateMinConfidence: number;
  maxAutoRemediationsPerScan: number;
  autoPrEnabled: boolean;
  maxAutoPrsPerScan: number;
}

export interface Repository {
  id: UUID;
  ownerId: UUID;
  githubRepoId: number;
  fullName: string; // e.g. "octocat/hello-world"
  name: string;
  owner: string;
  defaultBranch: string;
  private: boolean;
  description: string | null;
  htmlUrl: string;
  installationId: number | null;
  webhookId: number | null;
  webhookActive: boolean;
  language: string | null;
  stats: RepositoryStats | null;
  autoRemediation: AutoRemediationSettings;
  createdAt: string;
  updatedAt: string;
}

export interface RepositoryStats {
  fileCount: number;
  functionCount: number;
  classCount: number;
  linesOfCode: number;
  dependencyCount: number;
  lastScanAt: string | null;
  totalFindings: number;
  criticalFindings: number;
  openPullRequests: number;
}

export type ScanStageName =
  | 'QUEUED'
  | 'INGESTION'
  | 'ANALYSIS'
  | 'EMBEDDING'
  | 'AI_REMEDIATION'
  | 'VALIDATION'
  | 'PR_CREATION'
  | 'COMPLETED';

export type ScanStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface ScanStage {
  id: UUID;
  scanId: UUID;
  name: ScanStageName;
  status: ScanStatus;
  startedAt: string | null;
  finishedAt: string | null;
  progress: number; // 0-100
  message: string | null;
  metadata: Record<string, unknown> | null;
}

export interface Scan {
  id: UUID;
  repositoryId: UUID;
  triggeredBy: 'webhook' | 'manual' | 'schedule' | 'import';
  branch: string;
  commitSha: string;
  status: ScanStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  stages: ScanStage[];
  findingsCount: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  errorMessage: string | null;
  /** How many findings from this scan the automatic pipeline committed to
   *  remediating (0 if auto-remediation is off or no finding qualified). */
  autoRemediationTotal: number;
  /** How many of those per-finding remediation/validation chains have
   *  reached a terminal outcome (resolved, failed, or no-patch). */
  autoRemediationCompleted: number;
  /** How many pull requests the automatic pipeline has opened for this scan. */
  autoPrCount: number;
}

export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type FindingCategory = 'security' | 'complexity' | 'architecture' | 'quality';
export type FindingStatus = 'open' | 'ai_investigating' | 'patch_generated' | 'validating' | 'resolved' | 'wont_fix' | 'failed';

export interface FindingEvidence {
  filePath: string;
  startLine: number;
  endLine: number;
  snippet: string;
  note: string | null;
}

export interface Finding {
  id: UUID;
  scanId: UUID;
  repositoryId: UUID;
  ruleId: string;
  category: FindingCategory;
  severity: FindingSeverity;
  title: string;
  description: string;
  filePath: string;
  startLine: number;
  endLine: number;
  status: FindingStatus;
  evidence: FindingEvidence[];
  cwe: string | null;
  confidence: number;
  createdAt: string;
  patch?: Patch | null;
}

export interface AIRun {
  id: UUID;
  findingId: UUID;
  status: 'running' | 'completed' | 'failed';
  toolCalls: AIToolCall[];
  reasoning: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface AIToolCall {
  id: UUID;
  toolName: string;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  durationMs: number | null;
  error: string | null;
}

export interface Patch {
  id: UUID;
  findingId: UUID;
  aiRunId: UUID | null;
  diff: string;
  summary: string;
  status: 'pending' | 'validating' | 'passed' | 'failed' | 'applied';
  branchName: string | null;
  createdAt: string;
}

export interface ValidationRun {
  id: UUID;
  patchId: UUID;
  status: 'running' | 'passed' | 'failed';
  buildPassed: boolean | null;
  testsPassed: boolean | null;
  analysisRegression: boolean | null;
  logs: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface PullRequest {
  id: UUID;
  repositoryId: UUID;
  patchId: UUID | null;
  githubPrNumber: number;
  htmlUrl: string;
  title: string;
  branchName: string;
  status: 'open' | 'merged' | 'closed';
  createdAt: string;
}

export interface SystemStatus {
  api: 'up' | 'down';
  database: 'up' | 'down';
  redis: 'up' | 'down';
  queues: Record<string, { active: number; waiting: number; failed: number; completed: number }>;
  engine: 'up' | 'down';
  s3: 'up' | 'down' | 'not_configured';
  uptimeSeconds: number;
  integrations: {
    githubApp: boolean;
    githubOAuth: boolean;
    githubWebhook: boolean;
    awsS3: boolean;
    openAi: boolean;
  };
}

// ---- WebSocket event contract ----
export type ScanEventType =
  | 'SCAN_STARTED'
  | 'INGESTION_STARTED'
  | 'INGESTION_COMPLETED'
  | 'ANALYSIS_STARTED'
  | 'ANALYSIS_COMPLETED'
  | 'FINDINGS_GENERATED'
  | 'EMBEDDING_STARTED'
  | 'EMBEDDING_COMPLETED'
  | 'AI_STARTED'
  | 'AI_TOOL_CALL'
  | 'PATCH_GENERATED'
  | 'VALIDATION_STARTED'
  | 'TESTS_COMPLETED'
  | 'VALIDATION_COMPLETED'
  | 'PR_CREATED'
  | 'SCAN_COMPLETED'
  | 'SCAN_FAILED';

export interface ScanEvent {
  type: ScanEventType;
  scanId: UUID;
  repositoryId: UUID;
  timestamp: string;
  payload: Record<string, unknown>;
}
