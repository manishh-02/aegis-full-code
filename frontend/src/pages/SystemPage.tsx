import { Loader2, Database, Server, Cpu, Layers } from 'lucide-react';
import { useSystemStatus } from '../lib/queries';

function StatusDot({ up }: { up: boolean }) {
  return <span className={`w-2 h-2 rounded-full ${up ? 'bg-success' : 'bg-danger'}`} />;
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
    <div id="system-page" className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-lg font-bold text-white">System status</h1>
        <p className="text-sm text-slate-500 mt-0.5">Live health of Aegis infrastructure components.</p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="aegis-card p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Server size={16} className="text-slate-500" />
            <span className="text-sm text-slate-300">API</span>
          </div>
          <StatusDot up={status.api === 'up'} />
        </div>
        <div className="aegis-card p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Database size={16} className="text-slate-500" />
            <span className="text-sm text-slate-300">PostgreSQL</span>
          </div>
          <StatusDot up={status.database === 'up'} />
        </div>
        <div className="aegis-card p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers size={16} className="text-slate-500" />
            <span className="text-sm text-slate-300">Redis</span>
          </div>
          <StatusDot up={status.redis === 'up'} />
        </div>
        <div className="aegis-card p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cpu size={16} className="text-slate-500" />
            <span className="text-sm text-slate-300">C++ Engine</span>
          </div>
          <StatusDot up={status.engine === 'up'} />
        </div>
      </div>

      <div className="aegis-card p-4">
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
      </div>

      <div className="aegis-card p-4">
        <p className="text-xs text-slate-500">
          Uptime: <span className="text-slate-300 font-mono-num">{uptimeHours}h {uptimeMinutes}m</span>
        </p>
      </div>
    </div>
  );
}
