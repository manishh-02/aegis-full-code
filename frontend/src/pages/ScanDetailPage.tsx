import { useParams, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Loader2, Sparkles, GitPullRequest } from 'lucide-react';
import { useScan, useFindings, useRepository } from '../lib/queries';
import { useScanEvents } from '../hooks/useScanEvents';
import { ScanStatusBadge, SeverityBadge } from '../components/system/Badge';
import { PipelineStages } from '../components/scans/PipelineStages';
import { format } from 'date-fns';

export function ScanDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data: scan, isLoading } = useScan(id);
  const { data: repo } = useRepository(scan?.repositoryId);
  const { data: findings } = useFindings({ scanId: id });
  const { events } = useScanEvents(scan?.repositoryId);

  const scanEvents = events.filter((e) => e.scanId === id);

  if (isLoading || !scan) {
    return (
      <div className="flex items-center justify-center py-16 text-slate-500">
        <Loader2 className="animate-spin" size={20} />
      </div>
    );
  }

  return (
    <div id="scan-detail-page" className="space-y-6 max-w-6xl">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-lg font-bold text-white font-mono-num">{scan.commitSha.slice(0, 10)}</h1>
            <ScanStatusBadge status={scan.status} />
            {scan.triggeredBy === 'import' && (
              <span className="aegis-badge border border-violet-glow/40 bg-violet-glow/10 text-violet-glow">
                auto-scan on import
              </span>
            )}
          </div>
          <p className="text-sm text-slate-500 mt-0.5">
            {repo && <Link to={`/repositories/${repo.id}`} className="hover:text-slate-300">{repo.fullName}</Link>}{' '}
            &middot; {scan.branch} &middot; triggered by {scan.triggeredBy}
          </p>
        </div>
        {scan.errorMessage && (
          <p className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-md px-3 py-2 max-w-sm">
            {scan.errorMessage}
          </p>
        )}
      </div>

      {scan.autoRemediationTotal > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          id="auto-remediation-progress"
          className="aegis-card p-4 border-violet-glow/20"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
              <Sparkles size={14} className="text-violet-glow" />
              Automatic remediation
            </h2>
            <span className="text-xs text-slate-400 font-mono-num">
              {scan.autoRemediationCompleted} / {scan.autoRemediationTotal} chains resolved
            </span>
          </div>
          <div className="w-full h-1.5 bg-base-800 rounded-full mt-3 overflow-hidden">
            <motion.div
              className="h-full bg-gradient-to-r from-violet-glow to-accent-glow rounded-full"
              initial={{ width: 0 }}
              animate={{
                width: `${scan.autoRemediationTotal ? (scan.autoRemediationCompleted / scan.autoRemediationTotal) * 100 : 0}%`,
              }}
              transition={{ duration: 0.6 }}
            />
          </div>
          {scan.autoPrCount > 0 && (
            <p className="text-xs text-slate-500 mt-2 flex items-center gap-1.5">
              <GitPullRequest size={12} className="text-success" />
              {scan.autoPrCount} pull request{scan.autoPrCount > 1 ? 's' : ''} opened automatically
            </p>
          )}
        </motion.div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-1">
          <PipelineStages stages={scan.stages} />
        </div>

        <div className="lg:col-span-2 space-y-4">
          <div id="live-event-feed" className="aegis-card p-4">
            <h2 className="text-sm font-semibold text-slate-200 mb-3">Live event feed</h2>
            <div className="space-y-1 max-h-64 overflow-y-auto font-mono-num text-xs">
              {scanEvents.length === 0 && (
                <p className="text-slate-500 py-6 text-center">
                  Waiting for realtime events (only emitted while scan is active)...
                </p>
              )}
              {scanEvents
                .slice()
                .reverse()
                .map((event, idx) => (
                  <motion.div
                    key={idx}
                    initial={{ opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    className="flex items-center gap-2 px-2 py-1 rounded hover:bg-base-800"
                  >
                    <span className="text-slate-600">{format(new Date(event.timestamp), 'HH:mm:ss')}</span>
                    <span className="text-accent-glow">{event.type}</span>
                    {event.payload?.message != null && (
                      <span className="text-slate-500 truncate">{String(event.payload.message)}</span>
                    )}
                  </motion.div>
                ))}
            </div>
          </div>

          <div id="scan-findings-panel" className="aegis-card p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold text-slate-200">Findings from this scan</h2>
              <div className="flex gap-1.5 text-[11px]">
                <span className="text-danger">{scan.criticalCount} critical</span>
                <span className="text-orange-400">{scan.highCount} high</span>
                <span className="text-yellow-400">{scan.mediumCount} medium</span>
                <span className="text-blue-400">{scan.lowCount} low</span>
              </div>
            </div>
            <div className="space-y-1.5">
              {findings?.map((finding) => (
                <Link
                  key={finding.id}
                  to={`/findings/${finding.id}`}
                  className="flex items-center justify-between px-3 py-2 rounded-md hover:bg-base-800 gap-3 transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <SeverityBadge severity={finding.severity} />
                    <span className="text-xs text-slate-300 truncate">{finding.title}</span>
                  </div>
                  <span className="text-[11px] text-slate-500 font-mono-num shrink-0">
                    {finding.filePath}:{finding.startLine}
                  </span>
                </Link>
              ))}
              {(!findings || findings.length === 0) && (
                <p className="text-xs text-slate-500 py-8 text-center">
                  {scan.status === 'completed' ? 'No findings detected in this scan.' : 'Analysis in progress...'}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
