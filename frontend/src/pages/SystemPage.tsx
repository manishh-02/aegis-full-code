import { motion } from 'framer-motion';
import { Loader2, Database, Server, Cpu, Layers, Cloud } from 'lucide-react';
import { useSystemStatus } from '../lib/queries';

const containerVariants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.06 } },
};
const itemVariants = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.4, ease: [0.16, 1, 0.3, 1] as const } },
};

function StatusDot({ up }: { up: boolean }) {
  return <span className={`w-2 h-2 rounded-full ${up ? 'bg-success' : 'bg-danger'}`} />;
}

function IntegrationRow({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div className="flex items-center justify-between px-3 py-2 rounded-md bg-base-800">
      <span className="text-sm text-slate-300">{label}</span>
      <span className={`text-xs font-mono-num ${ok ? 'text-success' : 'text-slate-500'}`}>
        {ok ? 'configured' : 'not configured'}
      </span>
    </div>
  );
}

export function SystemPage() {
  const { data: status, isLoading } = useSystemStatus();

  if (isLoading || !status) {
    return (
      <div className="flex items-center justify-center py-16 text-slate-500">
        <Loader2 className="animate-spin" size={20} />
      </div>
    );
  }

  const uptimeHours = Math.floor(status.uptimeSeconds / 3600);
  const uptimeMinutes = Math.floor((status.uptimeSeconds % 3600) / 60);

  return (
    <motion.div id="system-page" className="space-y-6 max-w-5xl" initial="hidden" animate="show" variants={containerVariants}>
      <motion.div variants={itemVariants}>
        <h1 className="text-lg font-bold text-white">System status</h1>
        <p className="text-sm text-slate-500 mt-0.5">Live health of Aegis infrastructure components.</p>
      </motion.div>

      <motion.div variants={itemVariants} className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="aegis-card aegis-card-hover p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Server size={16} className="text-slate-500" />
            <span className="text-sm text-slate-300">API</span>
          </div>
          <StatusDot up={status.api === 'up'} />
        </div>
        <div className="aegis-card aegis-card-hover p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Database size={16} className="text-slate-500" />
            <span className="text-sm text-slate-300">PostgreSQL</span>
          </div>
          <StatusDot up={status.database === 'up'} />
        </div>
        <div className="aegis-card aegis-card-hover p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers size={16} className="text-slate-500" />
            <span className="text-sm text-slate-300">Redis</span>
          </div>
          <StatusDot up={status.redis === 'up'} />
        </div>
        <div className="aegis-card aegis-card-hover p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cpu size={16} className="text-slate-500" />
            <span className="text-sm text-slate-300">C++ Engine</span>
          </div>
          <StatusDot up={status.engine === 'up'} />
        </div>
        <div className="aegis-card aegis-card-hover p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cloud size={16} className="text-slate-500" />
            <span className="text-sm text-slate-300">AWS S3</span>
          </div>
          {status.s3 === 'not_configured' ? (
            <span className="text-xs text-slate-500">n/a</span>
          ) : (
            <StatusDot up={status.s3 === 'up'} />
          )}
        </div>
      </motion.div>

      <motion.div variants={itemVariants} className="aegis-card p-4">
        <h2 className="text-sm font-semibold text-slate-200 mb-3">Integrations</h2>
        <div className="space-y-2">
          <IntegrationRow label="GitHub App" ok={status.integrations.githubApp} />
          <IntegrationRow label="GitHub OAuth" ok={status.integrations.githubOAuth} />
          <IntegrationRow label="GitHub Webhook" ok={status.integrations.githubWebhook} />
          <IntegrationRow label="AWS S3" ok={status.integrations.awsS3} />
          <IntegrationRow label="GenAI (Gemini)" ok={status.integrations.openAi} />
        </div>
      </motion.div>

      <motion.div variants={itemVariants} className="aegis-card p-4">
        <h2 className="text-sm font-semibold text-slate-200 mb-3">Queue throughput</h2>
        <div className="space-y-2">
          {Object.entries(status.queues).map(([name, q]) => (
            <div key={name} className="flex items-center justify-between px-3 py-2 rounded-md bg-base-800">
              <span className="text-sm text-slate-300">{name}</span>
              <div className="flex items-center gap-4 text-xs font-mono-num">
                <span className="text-accent-glow">{q.active} active</span>
                <span className="text-slate-500">{q.waiting} waiting</span>
                <span className="text-success">{q.completed} done</span>
                <span className={q.failed > 0 ? 'text-danger' : 'text-slate-500'}>{q.failed} failed</span>
              </div>
            </div>
          ))}
          {Object.keys(status.queues).length === 0 && (
            <p className="text-xs text-slate-500 text-center py-6">No queue activity recorded yet.</p>
          )}
        </div>
      </motion.div>

      <motion.div variants={itemVariants} className="aegis-card p-4">
        <p className="text-xs text-slate-500">
          Uptime: <span className="text-slate-300 font-mono-num">{uptimeHours}h {uptimeMinutes}m</span>
        </p>
      </motion.div>
    </motion.div>
  );
}
