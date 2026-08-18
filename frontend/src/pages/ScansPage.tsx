import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Loader2 } from 'lucide-react';
import { useScans, useRepositories } from '../lib/queries';
import { ScanStatusBadge } from '../components/system/Badge';
import { formatDistanceToNow } from 'date-fns';

export function ScansPage() {
  const { data: scans, isLoading } = useScans();
  const { data: repos } = useRepositories();

  const repoName = (id: string) => repos?.find((r) => r.id === id)?.fullName ?? id;

  return (
    <div id="scans-page" className="space-y-5 max-w-6xl">
      <div>
        <h1 className="text-lg font-bold text-white">Scans</h1>
        <p className="text-sm text-slate-500 mt-0.5">Full pipeline execution history across all repositories.</p>
      </div>

      {isLoading && (
        <div className="flex items-center justify-center py-16 text-slate-500">
          <Loader2 className="animate-spin" size={20} />
        </div>
      )}

      <div className="aegis-card divide-y divide-base-700">
        {scans?.map((scan, idx) => (
          <motion.div
            key={scan.id}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: Math.min(idx * 0.02, 0.4) }}
          >
            <Link
              to={`/scans/${scan.id}`}
              className="flex items-center justify-between px-4 py-3 hover:bg-base-800 transition-colors"
            >
              <div className="flex items-center gap-3 min-w-0">
                <ScanStatusBadge status={scan.status} />
                <span className="text-sm text-slate-300 truncate">{repoName(scan.repositoryId)}</span>
                <span className="text-xs text-slate-500 font-mono-num">{scan.commitSha.slice(0, 7)}</span>
                <span className="text-xs text-slate-500">{scan.branch}</span>
                {scan.triggeredBy === 'import' && (
                  <span className="text-[10px] text-violet-glow uppercase tracking-wide">auto</span>
                )}
              </div>
              <div className="flex items-center gap-4 text-[11px] text-slate-500 shrink-0">
                {scan.criticalCount > 0 && <span className="text-danger">{scan.criticalCount} critical</span>}
                <span>{scan.findingsCount} findings</span>
                <span>{formatDistanceToNow(new Date(scan.createdAt), { addSuffix: true })}</span>
              </div>
            </Link>
          </motion.div>
        ))}
        {!isLoading && (!scans || scans.length === 0) && (
          <p className="text-xs text-slate-500 py-10 text-center">No scans have been run yet.</p>
        )}
      </div>
    </div>
  );
}
