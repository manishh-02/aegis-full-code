import type { FindingSeverity, ScanStatus, FindingStatus } from '../../types/domain';

const SEVERITY_STYLES: Record<FindingSeverity, string> = {
  critical: 'bg-severity-critical/15 text-severity-critical border-severity-critical/40',
  high: 'bg-severity-high/15 text-severity-high border-severity-high/40',
  medium: 'bg-severity-medium/15 text-severity-medium border-severity-medium/40',
  low: 'bg-severity-low/15 text-severity-low border-severity-low/40',
  info: 'bg-severity-info/15 text-severity-info border-severity-info/40',
};

export function SeverityBadge({ severity }: { severity: FindingSeverity }) {
  return (
    <span className={`aegis-badge border ${SEVERITY_STYLES[severity]}`}>{severity}</span>
  );
}

const SCAN_STATUS_STYLES: Record<ScanStatus, string> = {
  pending: 'bg-slate-500/15 text-slate-400 border-slate-500/30',
  running: 'bg-accent/15 text-accent-glow border-accent/40',
  completed: 'bg-success/15 text-success border-success/40',
  failed: 'bg-danger/15 text-danger border-danger/40',
  cancelled: 'bg-slate-600/15 text-slate-500 border-slate-600/30',
};

export function ScanStatusBadge({ status }: { status: ScanStatus }) {
  return <span className={`aegis-badge border ${SCAN_STATUS_STYLES[status]}`}>{status}</span>;
}

const FINDING_STATUS_STYLES: Record<FindingStatus, string> = {
  open: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
  ai_investigating: 'bg-accent/15 text-accent-glow border-accent/40',
  patch_generated: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/40',
  validating: 'bg-warn/15 text-warn border-warn/40',
  resolved: 'bg-success/15 text-success border-success/40',
  wont_fix: 'bg-slate-600/15 text-slate-500 border-slate-600/30',
  failed: 'bg-danger/15 text-danger border-danger/40',
};

export function FindingStatusBadge({ status }: { status: FindingStatus }) {
  return (
    <span className={`aegis-badge border ${FINDING_STATUS_STYLES[status]}`}>
      {status.replace('_', ' ')}
    </span>
  );
}
