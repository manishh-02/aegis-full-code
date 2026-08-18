import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { GitBranch, ShieldAlert, Activity, CheckCircle2, ArrowRight, Sparkles } from 'lucide-react';
import { useRepositories, useScans, useFindings } from '../lib/queries';
import { ScanStatusBadge, SeverityBadge } from '../components/system/Badge';
import { formatDistanceToNow } from 'date-fns';
import { useAuthStore } from '../store/authStore';

const containerVariants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.07 } },
};
const itemVariants = {
  hidden: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: { duration: 0.45, ease: [0.16, 1, 0.3, 1] as const } },
};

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
  const glowClass =
    tone === 'danger' ? 'bg-danger/10' : tone === 'success' ? 'bg-success/10' : 'bg-accent/10';
  return (
    <motion.div
      variants={itemVariants}
      whileHover={{ y: -3 }}
      className="aegis-card aegis-card-hover p-4 flex items-center gap-4 relative overflow-hidden group"
    >
      <div className={`absolute -right-6 -top-6 w-20 h-20 rounded-full ${glowClass} blur-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-500`} />
      <div className={`w-10 h-10 rounded-md bg-base-800 flex items-center justify-center ${toneClass} relative z-10`}>
        <Icon size={18} />
      </div>
      <div className="relative z-10">
        <p className="text-2xl font-bold text-white font-mono-num leading-none">{value}</p>
        <p className="text-xs text-slate-500 mt-1">{label}</p>
      </div>
    </motion.div>
  );
}

export function OverviewPage() {
  const { user } = useAuthStore();
  const { data: repos } = useRepositories();
  const { data: scans } = useScans();
  const { data: findings } = useFindings({});

  const activeScans = scans?.filter((s) => s.status === 'running' || s.status === 'pending') ?? [];
  const criticalFindings = findings?.filter((f) => f.severity === 'critical' && f.status !== 'resolved') ?? [];
  const resolvedCount = findings?.filter((f) => f.status === 'resolved').length ?? 0;

  const firstName = user?.name?.split(' ')[0] ?? user?.name;

  return (
    <motion.div
      id="overview-page"
      className="space-y-6 max-w-6xl"
      initial="hidden"
      animate="show"
      variants={containerVariants}
    >
      <motion.div variants={itemVariants} className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-display font-bold text-white flex items-center gap-2">
            Welcome back{firstName ? `, ${firstName}` : ''}
            <motion.span
              animate={{ rotate: [0, 15, -10, 15, 0] }}
              transition={{ duration: 1.4, repeat: Infinity, repeatDelay: 4 }}
            >
              👋
            </motion.span>
          </h1>
          <p className="text-sm text-slate-500 mt-1">Autonomous remediation activity across all connected repositories.</p>
        </div>
        {activeScans.length > 0 && (
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-accent/10 border border-accent/30 text-xs text-accent-glow">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent-glow opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-accent-glow" />
            </span>
            {activeScans.length} scan{activeScans.length > 1 ? 's' : ''} in progress
          </div>
        )}
      </motion.div>

      <div id="overview-stats" className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="Repositories" value={repos?.length ?? 0} icon={GitBranch} />
        <StatCard label="Active scans" value={activeScans.length} icon={Activity} tone={activeScans.length ? 'success' : 'default'} />
        <StatCard label="Critical findings" value={criticalFindings.length} icon={ShieldAlert} tone={criticalFindings.length ? 'danger' : 'default'} />
        <StatCard label="Resolved findings" value={resolvedCount} icon={CheckCircle2} tone="success" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <motion.div variants={itemVariants} id="recent-scans-panel" className="aegis-card p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
              <Activity size={14} className="text-accent-glow" />
              Recent scans
            </h2>
            <Link to="/scans" className="text-xs text-accent-glow hover:underline flex items-center gap-1 group">
              View all <ArrowRight size={12} className="group-hover:translate-x-0.5 transition-transform" />
            </Link>
          </div>
          <div className="space-y-1.5">
            {(scans ?? []).slice(0, 6).map((scan, idx) => (
              <motion.div
                key={scan.id}
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: idx * 0.04 }}
              >
                <Link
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
              </motion.div>
            ))}
            {(!scans || scans.length === 0) && (
              <p className="text-xs text-slate-500 px-3 py-4 text-center">No scans yet. Connect a repository to begin.</p>
            )}
          </div>
        </motion.div>

        <motion.div variants={itemVariants} id="top-findings-panel" className="aegis-card p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
              <Sparkles size={14} className="text-violet-glow" />
              High-priority findings
            </h2>
            <Link to="/findings" className="text-xs text-accent-glow hover:underline flex items-center gap-1 group">
              View all <ArrowRight size={12} className="group-hover:translate-x-0.5 transition-transform" />
            </Link>
          </div>
          <div className="space-y-1.5">
            {(findings ?? [])
              .filter((f) => f.status !== 'resolved')
              .sort((a, b) => severityRank(b.severity) - severityRank(a.severity))
              .slice(0, 6)
              .map((finding, idx) => (
                <motion.div
                  key={finding.id}
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: idx * 0.04 }}
                >
                  <Link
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
                </motion.div>
              ))}
            {(!findings || findings.length === 0) && (
              <p className="text-xs text-slate-500 px-3 py-4 text-center">No findings recorded yet.</p>
            )}
          </div>
        </motion.div>
      </div>
    </motion.div>
  );
}

function severityRank(severity: string) {
  return { critical: 4, high: 3, medium: 2, low: 1, info: 0 }[severity] ?? 0;
}
