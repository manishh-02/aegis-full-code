-- Adds configurable, production-safe automatic-remediation settings to
-- `repositories`, and per-scan counters to `scans` so the orchestrator can
-- track how many findings/PRs an automatic pipeline run has spawned without
-- ever creating an unbounded number of AI patches or GitHub pull requests.
--
-- Design rationale (see docs/PROGRESS.md for the full writeup): blindly
-- auto-remediating every finding in a scan would be unsafe (noisy PRs, high
-- GenAI API cost, low-confidence patches merged without review). Instead:
--   * auto_remediate: master per-repository on/off switch for the automatic
--     hand-off from EMBEDDING -> AI_REMEDIATION. Manual remediation via
--     POST /api/findings/:id/remediate always remains available regardless
--     of this setting.
--   * auto_remediate_min_severity: only findings at or above this severity
--     are auto-selected (critical > high > medium > low > info).
--   * auto_remediate_min_confidence: only findings whose static-analysis
--     confidence score is at or above this threshold are auto-selected.
--   * max_auto_remediations_per_scan: hard cap on how many findings from a
--     single scan are ever sent to the AI-remediation queue automatically.
--   * auto_pr_enabled: whether a passing validation is allowed to
--     automatically open a real GitHub PR. When false, auto-remediation
--     still runs and produces validated patches, but a human must open the
--     PR manually (there is currently no manual "create PR" endpoint — this
--     is intentionally a future extension point, documented in README).
--   * max_auto_prs_per_scan: hard cap on how many pull requests a single
--     scan's automatic pipeline is allowed to create.

ALTER TABLE repositories
  ADD COLUMN auto_remediate BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN auto_remediate_min_severity TEXT NOT NULL DEFAULT 'high'
    CHECK (auto_remediate_min_severity IN ('critical', 'high', 'medium', 'low', 'info')),
  ADD COLUMN auto_remediate_min_confidence REAL NOT NULL DEFAULT 0.6
    CHECK (auto_remediate_min_confidence BETWEEN 0 AND 1),
  ADD COLUMN max_auto_remediations_per_scan INTEGER NOT NULL DEFAULT 5
    CHECK (max_auto_remediations_per_scan >= 0),
  ADD COLUMN auto_pr_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN max_auto_prs_per_scan INTEGER NOT NULL DEFAULT 3
    CHECK (max_auto_prs_per_scan >= 0);

-- Per-scan counters that let the orchestrator know (a) how many findings it
-- committed to auto-remediating when EMBEDDING finished, (b) how many of
-- those per-finding remediation/validation/PR chains have since reached a
-- terminal outcome, and (c) how many PRs have actually been opened so far
-- (checked-and-incremented atomically to enforce max_auto_prs_per_scan even
-- though many validations can finish concurrently).
ALTER TABLE scans
  ADD COLUMN auto_remediation_total INTEGER NOT NULL DEFAULT 0
    CHECK (auto_remediation_total >= 0),
  ADD COLUMN auto_remediation_completed INTEGER NOT NULL DEFAULT 0
    CHECK (auto_remediation_completed >= 0),
  ADD COLUMN auto_pr_count INTEGER NOT NULL DEFAULT 0
    CHECK (auto_pr_count >= 0);

-- `triggered_by` gains 'import' to distinguish "scan auto-started because a
-- repository was just imported" from a user explicitly clicking "Run scan"
-- ('manual') in the UI. This is purely informational (same ingestion code
-- path either way) but keeps scan history honest about why each scan ran.
ALTER TABLE scans DROP CONSTRAINT scans_triggered_by_check;
ALTER TABLE scans ADD CONSTRAINT scans_triggered_by_check
  CHECK (triggered_by IN ('webhook', 'manual', 'schedule', 'import'));
