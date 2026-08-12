// Core domain types — mirrors frontend/src/types/domain.ts by contract.
// These describe the shape returned by REST endpoints and emitted over
// WebSocket, mapped from snake_case DB rows in the repository layer.

export type UUID = string;

export type UserRole = 'admin' | 'member' | 'viewer';

export interface User {
  id: UUID;
  email: string;
  name: string;
  avatarUrl: string | null;
  role: UserRole;
  githubLogin: string | null;
  createdAt: string;
}

export interface AuthenticatedUser {
  id: UUID;
  email: string;
  role: UserRole;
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

export interface Repository {
  id: UUID;
  ownerId: UUID;
  githubRepoId: number;
  fullName: string;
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
  createdAt: string;
  updatedAt: string;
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
  progress: number;
  message: string | null;
  metadata: Record<string, unknown> | null;
}

export interface Scan {
  id: UUID;
  repositoryId: UUID;
  triggeredBy: 'webhook' | 'manual' | 'schedule';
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
  /** S3 object key of the archived repository snapshot, or null if AWS S3
   *  is not configured / upload has not happened (local-disk-only). */
  s3SnapshotKey: string | null;
}

export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type FindingCategory = 'security' | 'complexity' | 'architecture' | 'quality';
export type FindingStatus =
  | 'open'
  | 'ai_investigating'
  | 'patch_generated'
  | 'validating'
  | 'resolved'
  | 'wont_fix'
  | 'failed';

export interface FindingEvidence {
  filePath: string;
  startLine: number;
  endLine: number;
  snippet: string;
  note: string | null;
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
  queues: Record<
    string,
    { active: number; waiting: number; failed: number; completed: number }
  >;
  engine: 'up' | 'down';
  /** Live-checked S3 bucket reachability (HeadBucket), distinct from
   *  `integrations.awsS3` which only means "credentials are present". */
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
