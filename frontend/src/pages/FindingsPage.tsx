import { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Loader2 } from 'lucide-react';
import { useFindings, useRepositories } from '../lib/queries';
import { SeverityBadge, FindingStatusBadge } from '../components/system/Badge';
import type { FindingSeverity } from '../types/domain';

const SEVERITIES: FindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];

export function FindingsPage() {
  const [severity, setSeverity] = useState<FindingSeverity | 'all'>('all');
  const { data: findings, isLoading } = useFindings({});
  const { data: repos } = useRepositories();

  const repoName = (id: string) => repos?.find((r) => r.id === id)?.fullName ?? '';

  const filtered = findings?.filter((f) => severity === 'all' || f.severity === severity);

  return (
    <div id="findings-page" className="space-y-5 max-w-6xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-white">Findings</h1>
          <p className="text-sm text-slate-500 mt-0.5">Security, complexity, architecture, and quality findings.</p>
        </div>
        <div className="flex items-center gap-1.5" id="severity-filter">
          <button
            onClick={() => setSeverity('all')}
            className={`aegis-badge border ${severity === 'all' ? 'border-accent/50 bg-accent/15 text-accent-glow' : 'border-base-600 text-slate-500'}`}
          >
            all
          </button>
          {SEVERITIES.map((s) => (
            <button
              key={s}
              onClick={() => setSeverity(s)}
              className={`transition-opacity ${severity !== 'all' && severity !== s ? 'opacity-40' : ''}`}
            >
              <SeverityBadge severity={s} />
            </button>
          ))}
        </div>
      </div>

      {isLoading && (
        <div className="flex items-center justify-center py-16 text-slate-500">
          <Loader2 className="animate-spin" size={20} />
        </div>
      )}

      <div className="aegis-card divide-y divide-base-700">
        {filtered?.map((finding, idx) => (
          <motion.div
            key={finding.id}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: Math.min(idx * 0.02, 0.4) }}
          >
            <Link
              to={`/findings/${finding.id}`}
              className="flex items-center justify-between px-4 py-3 hover:bg-base-800 transition-colors gap-4"
            >
              <div className="flex items-center gap-3 min-w-0">
                <SeverityBadge severity={finding.severity} />
                <span className="text-sm text-slate-300 truncate">{finding.title}</span>
                <span className="text-[11px] text-slate-500 uppercase shrink-0">{finding.category}</span>
              </div>
              <div className="flex items-center gap-4 text-[11px] text-slate-500 shrink-0">
                <span className="hidden md:inline truncate max-w-[160px]">{repoName(finding.repositoryId)}</span>
                <span className="font-mono-num">{finding.filePath.split('/').pop()}:{finding.startLine}</span>
                <FindingStatusBadge status={finding.status} />
              </div>
            </Link>
          </motion.div>
        ))}
        {!isLoading && (!filtered || filtered.length === 0) && (
          <p className="text-xs text-slate-500 py-10 text-center">No findings match this filter.</p>
        )}
      </div>
    </div>
  );
}
