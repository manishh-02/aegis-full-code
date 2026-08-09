-- Aegis initial relational schema.
-- Uses pgvector for semantic embeddings (repository intelligence / RAG).

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS vector;

-- ============================================================================
-- Users & authentication
-- ============================================================================
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT, -- NULL for GitHub-OAuth-only accounts
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member', 'viewer')),
  github_login TEXT,
  github_user_id BIGINT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_users_github_user_id ON users(github_user_id);

CREATE TABLE refresh_tokens (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_refresh_tokens_user_id ON refresh_tokens(user_id);
CREATE INDEX idx_refresh_tokens_token_hash ON refresh_tokens(token_hash);

-- ============================================================================
-- GitHub connections (per-user OAuth token / App installation linkage)
-- ============================================================================
CREATE TABLE github_connections (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  github_account_login TEXT NOT NULL,
  access_token_encrypted TEXT, -- OAuth user token, encrypted at rest by application layer
  installation_id BIGINT,       -- GitHub App installation ID, if installed via the App flow
  scopes TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, github_account_login)
);

-- ============================================================================
-- Repositories
-- ============================================================================
CREATE TABLE repositories (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  github_repo_id BIGINT NOT NULL,
  full_name TEXT NOT NULL,
  name TEXT NOT NULL,
  owner TEXT NOT NULL,
  default_branch TEXT NOT NULL DEFAULT 'main',
  is_private BOOLEAN NOT NULL DEFAULT false,
  description TEXT,
  html_url TEXT NOT NULL,
  installation_id BIGINT,
  webhook_id BIGINT,
  webhook_active BOOLEAN NOT NULL DEFAULT false,
  language TEXT,
  s3_snapshot_prefix TEXT, -- S3 key prefix under which repo snapshots/artifacts are stored
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_id, github_repo_id)
);
CREATE INDEX idx_repositories_owner_id ON repositories(owner_id);
CREATE INDEX idx_repositories_github_repo_id ON repositories(github_repo_id);

CREATE TABLE repository_stats (
  repository_id UUID PRIMARY KEY REFERENCES repositories(id) ON DELETE CASCADE,
  file_count INTEGER NOT NULL DEFAULT 0,
  function_count INTEGER NOT NULL DEFAULT 0,
  class_count INTEGER NOT NULL DEFAULT 0,
  lines_of_code INTEGER NOT NULL DEFAULT 0,
  dependency_count INTEGER NOT NULL DEFAULT 0,
  last_scan_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- Branches & commits
-- ============================================================================
CREATE TABLE branches (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  repository_id UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  head_commit_sha TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (repository_id, name)
);

CREATE TABLE commits (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  repository_id UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  sha TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  author_name TEXT,
  author_email TEXT,
  message TEXT,
  committed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (repository_id, sha)
);
CREATE INDEX idx_commits_repository_id ON commits(repository_id);

-- ============================================================================
-- Scans & scan stages (pipeline execution tracking)
-- ============================================================================
CREATE TABLE scans (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  repository_id UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  triggered_by TEXT NOT NULL CHECK (triggered_by IN ('webhook', 'manual', 'schedule')),
  triggered_by_user_id UUID REFERENCES users(id),
  branch TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
  s3_snapshot_key TEXT, -- S3 object key of the ingested repository snapshot archive
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX idx_scans_repository_id ON scans(repository_id);
CREATE INDEX idx_scans_status ON scans(status);
CREATE INDEX idx_scans_commit_sha ON scans(commit_sha);

CREATE TABLE scan_stages (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  scan_id UUID NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (name IN (
    'QUEUED', 'INGESTION', 'ANALYSIS', 'EMBEDDING', 'AI_REMEDIATION',
    'VALIDATION', 'PR_CREATION', 'COMPLETED'
  )),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
  progress SMALLINT NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  message TEXT,
  metadata JSONB,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  UNIQUE (scan_id, name)
);
CREATE INDEX idx_scan_stages_scan_id ON scan_stages(scan_id);

-- ============================================================================
-- Analysis results (raw output persisted from the C++ engine via gRPC)
-- ============================================================================
CREATE TABLE analysis_results (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  scan_id UUID NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  repository_id UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  engine_version TEXT,
  file_count INTEGER,
  function_count INTEGER,
  class_count INTEGER,
  duration_ms INTEGER,
  dependency_graph JSONB,   -- adjacency-list representation
  call_graph JSONB,         -- adjacency-list representation
  circular_dependencies JSONB, -- Tarjan SCC output: list of cycles
  s3_ast_artifact_key TEXT, -- large AST/CFG artifacts live in S3, referenced here
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_analysis_results_scan_id ON analysis_results(scan_id);

-- ============================================================================
-- Findings & evidence
-- ============================================================================
CREATE TABLE findings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  scan_id UUID NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  repository_id UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('security', 'complexity', 'architecture', 'quality')),
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  file_path TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN (
    'open', 'ai_investigating', 'patch_generated', 'validating', 'resolved', 'wont_fix', 'failed'
  )),
  cwe TEXT,
  confidence REAL NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0 AND 1),
  fingerprint TEXT NOT NULL, -- stable hash for de-duplication across scans
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_findings_scan_id ON findings(scan_id);
CREATE INDEX idx_findings_repository_id ON findings(repository_id);
CREATE INDEX idx_findings_severity ON findings(severity);
CREATE INDEX idx_findings_status ON findings(status);
CREATE INDEX idx_findings_fingerprint ON findings(fingerprint);

CREATE TABLE finding_evidence (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  finding_id UUID NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  snippet TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_finding_evidence_finding_id ON finding_evidence(finding_id);

-- ============================================================================
-- AI runs & tool calls (GenAI agent investigation trace)
-- ============================================================================
CREATE TABLE ai_runs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  finding_id UUID NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  model TEXT,
  reasoning TEXT,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX idx_ai_runs_finding_id ON ai_runs(finding_id);

CREATE TABLE ai_tool_calls (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  ai_run_id UUID NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  input JSONB NOT NULL,
  output JSONB,
  error TEXT,
  duration_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_ai_tool_calls_ai_run_id ON ai_tool_calls(ai_run_id);

-- ============================================================================
-- Embeddings (pgvector) — repository intelligence / RAG
-- text-embedding-3-small dimensionality is 1536; stored explicitly so the
-- index type (HNSW) is declared correctly.
-- ============================================================================
CREATE TABLE code_chunks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  repository_id UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  scan_id UUID REFERENCES scans(id) ON DELETE SET NULL,
  file_path TEXT NOT NULL,
  symbol_name TEXT,
  symbol_kind TEXT CHECK (symbol_kind IN ('function', 'class', 'method', 'file', 'module')),
  start_line INTEGER,
  end_line INTEGER,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedding vector(1536),
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (repository_id, content_hash)
);
CREATE INDEX idx_code_chunks_repository_id ON code_chunks(repository_id);
CREATE INDEX idx_code_chunks_file_path ON code_chunks(file_path);
-- HNSW index for fast approximate nearest-neighbor semantic search.
CREATE INDEX idx_code_chunks_embedding_hnsw ON code_chunks
  USING hnsw (embedding vector_cosine_ops);

-- ============================================================================
-- Patches & validation runs (remediation pipeline)
-- ============================================================================
CREATE TABLE patches (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  finding_id UUID NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  ai_run_id UUID REFERENCES ai_runs(id) ON DELETE SET NULL,
  diff TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'validating', 'passed', 'failed', 'applied')),
  branch_name TEXT,
  s3_artifact_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_patches_finding_id ON patches(finding_id);

CREATE TABLE validation_runs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  patch_id UUID NOT NULL REFERENCES patches(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'passed', 'failed')),
  build_passed BOOLEAN,
  tests_passed BOOLEAN,
  analysis_regression BOOLEAN,
  logs TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX idx_validation_runs_patch_id ON validation_runs(patch_id);

-- ============================================================================
-- Pull requests
-- ============================================================================
CREATE TABLE pull_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  repository_id UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  patch_id UUID REFERENCES patches(id) ON DELETE SET NULL,
  github_pr_number INTEGER NOT NULL,
  html_url TEXT NOT NULL,
  title TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'merged', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (repository_id, github_pr_number)
);
CREATE INDEX idx_pull_requests_repository_id ON pull_requests(repository_id);

-- ============================================================================
-- Audit logs
-- ============================================================================
CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  resource_type TEXT,
  resource_id UUID,
  request_id TEXT,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_logs_user_id ON audit_logs(user_id);
CREATE INDEX idx_audit_logs_resource ON audit_logs(resource_type, resource_id);
CREATE INDEX idx_audit_logs_created_at ON audit_logs(created_at);
