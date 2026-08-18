ALTER TABLE scans DROP CONSTRAINT scans_triggered_by_check;
ALTER TABLE scans ADD CONSTRAINT scans_triggered_by_check
  CHECK (triggered_by IN ('webhook', 'manual', 'schedule'));

ALTER TABLE scans
  DROP COLUMN auto_remediation_total,
  DROP COLUMN auto_remediation_completed,
  DROP COLUMN auto_pr_count;

ALTER TABLE repositories
  DROP COLUMN auto_remediate,
  DROP COLUMN auto_remediate_min_severity,
  DROP COLUMN auto_remediate_min_confidence,
  DROP COLUMN max_auto_remediations_per_scan,
  DROP COLUMN auto_pr_enabled,
  DROP COLUMN max_auto_prs_per_scan;
