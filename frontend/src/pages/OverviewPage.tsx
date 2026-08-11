import { Link } from 'react-router-dom';
import { GitBranch, ShieldAlert, Activity, CheckCircle2, ArrowRight } from 'lucide-react';
import { useRepositories, useScans, useFindings } from '../lib/queries';
import { ScanStatusBadge, SeverityBadge } from '../components/system/Badge';
import { formatDistanceToNow } from 'date-fns';

function StatCard({
  label,
  value,
  icon: Icon,
  tone = 'default',
}: {
  label: string;
  value: number | string;
  icon: typeof GitBranch;
  tone?: 'default' | 'danger' | 'success';
}) {
  const toneClass =
    tone === 'danger' ? 'text-danger' : tone === 'success' ? 'text-success' : 'text-accent-glow';
  return (
    <div className="aegis-card p-4 flex items-center gap-4">
      <div className={`w-10 h-10 rounded-md bg-base-800 flex items-center justify-center ${toneClass}`}>
        <Icon size={18} />
      </div>
      <div>
        <p className="text-2xl font-bold text-white font-mono-num leading-none">{value}</p>
        <p className="text-xs text-slate-500 mt-1">{label}</p>
      </div>
    </div>
  );
}

export function OverviewPage() {
  const { data: repos } = useRepositories();
  const { data: scans } = useScans();
  const { data: findings } = useFindings({});

  const activeScans = scans?.filter((s) => s.status === 'running' || s.status === 'pending') ?? [];
  const criticalFindings = findings?.filter((f) => f.severity === 'critical' && f.status !== 'resolved') ?? [];
  const resolvedCount = findings?.filter((f) => f.status === 'resolved').length ?? 0;

  return (
    <div id="overview-page" className="space-y-6 max-w-6xl">
      <div>
        <h1 className="text-lg font-bold text-white">Overview</h1>
        <p className="text-sm text-slate-500 mt-0.5">Autonomous remediation activity across all connected repositories.</p>
      </div>

      <div id="overview-stats" className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="Repositories" value={repos?.length ?? 0} icon={GitBranch} />
        <StatCard label="Active scans" value={activeScans.length} icon={Activity} tone={activeScans.length ? 'success' : 'default'} />
        <StatCard label="Critical findings" value={criticalFindings.length} icon={ShieldAlert} tone={criticalFindings.length ? 'danger' : 'default'} />
        <StatCard label="Resolved findings" value={resolvedCount} icon={CheckCircle2} tone="success" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div id="recent-scans-panel" className="aegis-card p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-200">Recent scans</h2>
            <Link to="/scans" className="text-xs text-accent-glow hover:underline flex items-center gap-1">
              View all <ArrowRight size={12} />
            </Link>
          </div>
          <div className="space-y-1.5">
            {(scans ?? []).slice(0, 6).map((scan) => (
              <Link
                key={scan.id}
                to={`/scans/${scan.id}`}
                className="flex items-center justify-between px-3 py-2 rounded-md hover:bg-base-800 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <ScanStatusBadge status={scan.status} />
                  <span className="text-xs text-slate-400 truncate font-mono-num">{scan.commitSha.slice(0, 7)}</span>
                  <span className="text-xs text-slate-500 truncate">{scan.branch}</span>
                </div>
                <span className="text-[11px] text-slate-500 shrink-0">
                  {formatDistanceToNow(new Date(scan.createdAt), { addSuffix: true })}
                </span>
              </Link>
            ))}
            {(!scans || scans.length === 0) && (
              <p className="text-xs text-slate-500 px-3 py-4 text-center">No scans yet. Connect a repository to begin.</p>
            )}
          </div>
        </div>

        <div id="top-findings-panel" className="aegis-card p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-200">High-priority findings</h2>
            <Link to="/findings" className="text-xs text-accent-glow hover:underline flex items-center gap-1">
              View all <ArrowRight size={12} />
            </Link>
          </div>
          <div className="space-y-1.5">
            {(findings ?? [])
              .filter((f) => f.status !== 'resolved')
              .sort((a, b) => severityRank(b.severity) - severityRank(a.severity))
              .slice(0, 6)
              .map((finding) => (
                <Link
                  key={finding.id}
                  to={`/findings/${finding.id}`}
                  className="flex items-center justify-between px-3 py-2 rounded-md hover:bg-base-800 transition-colors gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <SeverityBadge severity={finding.severity} />
                    <span className="text-xs text-slate-300 truncate">{finding.title}</span>
                  </div>
                  <span className="text-[11px] text-slate-500 truncate shrink-0 max-w-[140px] font-mono-num">
                    {finding.filePath.split('/').pop()}
                  </span>
                </Link>
              ))}
            {(!findings || findings.length === 0) && (
              <p className="text-xs text-slate-500 px-3 py-4 text-center">No findings recorded yet.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function severityRank(severity: string) {
  return { critical: 4, high: 3, medium: 2, low: 1, info: 0 }[severity] ?? 0;
}
