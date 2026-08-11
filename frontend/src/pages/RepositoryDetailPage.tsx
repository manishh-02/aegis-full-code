import { useParams, Link } from 'react-router-dom';
import { PlayCircle, ExternalLink, Loader2 } from 'lucide-react';
import { useRepository, useScans, useFindings, useTriggerScan, usePullRequests } from '../lib/queries';
import { ScanStatusBadge, SeverityBadge } from '../components/system/Badge';
import { formatDistanceToNow } from 'date-fns';

export function RepositoryDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data: repo, isLoading } = useRepository(id);
  const { data: scans } = useScans(id);
  const { data: findings } = useFindings({ repositoryId: id });
  const { data: pullRequests } = usePullRequests(id);
  const triggerScan = useTriggerScan();

  if (isLoading || !repo) {
    return (
      <div className="flex items-center justify-center py-16 text-slate-500">
        <Loader2 className="animate-spin" size={20} />
      </div>
    );
  }

  return (
    <div id="repository-detail-page" className="space-y-6 max-w-6xl">
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-bold text-white">{repo.fullName}</h1>
            <a href={repo.htmlUrl} target="_blank" rel="noreferrer" className="text-slate-500 hover:text-slate-300">
              <ExternalLink size={14} />
            </a>
          </div>
          <p className="text-sm text-slate-500 mt-0.5">{repo.description || 'No description provided.'}</p>
        </div>
        <button
          id="trigger-scan-button"
          onClick={() => triggerScan.mutate(repo.id)}
          disabled={triggerScan.isPending}
          className="aegis-btn-primary"
        >
          {triggerScan.isPending ? <Loader2 size={15} className="animate-spin" /> : <PlayCircle size={15} />}
          Run scan
        </button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[
          ['Files', repo.stats?.fileCount ?? '—'],
          ['Functions', repo.stats?.functionCount ?? '—'],
          ['Classes', repo.stats?.classCount ?? '—'],
          ['LOC', repo.stats?.linesOfCode ?? '—'],
          ['Dependencies', repo.stats?.dependencyCount ?? '—'],
        ].map(([label, value]) => (
          <div key={label as string} className="aegis-card p-3 text-center">
            <p className="text-lg font-bold text-white font-mono-num">{value}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">{label}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div id="repo-scans-panel" className="lg:col-span-2 aegis-card p-4">
          <h2 className="text-sm font-semibold text-slate-200 mb-3">Scan history</h2>
          <div className="space-y-1.5">
            {scans?.map((scan) => (
              <Link
                key={scan.id}
                to={`/scans/${scan.id}`}
                className="flex items-center justify-between px-3 py-2 rounded-md hover:bg-base-800"
              >
                <div className="flex items-center gap-2.5">
                  <ScanStatusBadge status={scan.status} />
                  <span className="text-xs text-slate-400 font-mono-num">{scan.commitSha.slice(0, 7)}</span>
                  <span className="text-xs text-slate-500">{scan.branch}</span>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-slate-500">
                  {scan.findingsCount > 0 && <span>{scan.findingsCount} findings</span>}
                  <span>{formatDistanceToNow(new Date(scan.createdAt), { addSuffix: true })}</span>
                </div>
              </Link>
            ))}
            {(!scans || scans.length === 0) && (
              <p className="text-xs text-slate-500 py-8 text-center">No scans yet. Trigger the first scan above.</p>
            )}
          </div>
        </div>

        <div id="repo-prs-panel" className="aegis-card p-4">
          <h2 className="text-sm font-semibold text-slate-200 mb-3">Pull requests</h2>
          <div className="space-y-1.5">
            {pullRequests?.map((pr) => (
              <a
                key={pr.id}
                href={pr.htmlUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-between px-3 py-2 rounded-md hover:bg-base-800"
              >
                <span className="text-xs text-slate-300 truncate">#{pr.githubPrNumber} {pr.title}</span>
                <span
                  className={`aegis-badge border ${pr.status === 'open' ? 'border-success/40 text-success bg-success/10' : 'border-slate-500/30 text-slate-500 bg-slate-500/10'}`}
                >
                  {pr.status}
                </span>
              </a>
            ))}
            {(!pullRequests || pullRequests.length === 0) && (
              <p className="text-xs text-slate-500 py-8 text-center">No pull requests generated yet.</p>
            )}
          </div>
        </div>
      </div>

      <div id="repo-findings-panel" className="aegis-card p-4">
        <h2 className="text-sm font-semibold text-slate-200 mb-3">Open findings</h2>
        <div className="space-y-1.5">
          {findings
            ?.filter((f) => f.status !== 'resolved')
            .slice(0, 10)
            .map((finding) => (
              <Link
                key={finding.id}
                to={`/findings/${finding.id}`}
                className="flex items-center justify-between px-3 py-2 rounded-md hover:bg-base-800 gap-3"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <SeverityBadge severity={finding.severity} />
                  <span className="text-xs text-slate-300 truncate">{finding.title}</span>
                </div>
                <span className="text-[11px] text-slate-500 font-mono-num shrink-0">{finding.filePath}:{finding.startLine}</span>
              </Link>
            ))}
          {(!findings || findings.length === 0) && (
            <p className="text-xs text-slate-500 py-8 text-center">No findings recorded for this repository yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
