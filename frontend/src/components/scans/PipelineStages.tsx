import { motion } from 'framer-motion';
import { Check, Loader2, X, Clock } from 'lucide-react';
import type { ScanStage, ScanStageName } from '../../types/domain';

const STAGE_ORDER: ScanStageName[] = [
  'QUEUED',
  'INGESTION',
  'ANALYSIS',
  'EMBEDDING',
  'AI_REMEDIATION',
  'VALIDATION',
  'PR_CREATION',
  'COMPLETED',
];

const STAGE_LABELS: Record<ScanStageName, string> = {
  QUEUED: 'Queued',
  INGESTION: 'Repository Ingestion',
  ANALYSIS: 'C++ Static Analysis',
  EMBEDDING: 'Embedding & Indexing',
  AI_REMEDIATION: 'AI Remediation',
  VALIDATION: 'Sandbox Validation',
  PR_CREATION: 'GitHub PR Creation',
  COMPLETED: 'Completed',
};

export function PipelineStages({ stages }: { stages: ScanStage[] }) {
  const byName = new Map(stages.map((s) => [s.name, s]));

  return (
    <div id="pipeline-stages" className="aegis-card p-4">
      <h2 className="text-sm font-semibold text-slate-200 mb-4">Pipeline progress</h2>
      <div className="space-y-0.5">
        {STAGE_ORDER.map((name, idx) => {
          const stage = byName.get(name);
          const status = stage?.status ?? 'pending';
          return (
            <motion.div
              key={name}
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: idx * 0.05, duration: 0.35 }}
              className="flex items-start gap-3 relative"
            >
              {idx < STAGE_ORDER.length - 1 && (
                <div
                  className={`absolute left-[11px] top-6 w-px h-[calc(100%-8px)] transition-colors duration-500 ${
                    status === 'completed' ? 'bg-success/50' : 'bg-base-700'
                  }`}
                />
              )}
              <StageIcon status={status} />
              <div className="flex-1 pb-4 min-w-0">
                <div className="flex items-center justify-between">
                  <p className={`text-sm font-medium transition-colors ${status === 'pending' ? 'text-slate-500' : 'text-slate-200'}`}>
                    {STAGE_LABELS[name]}
                  </p>
                  {status === 'running' && (
                    <motion.span
                      key={stage?.progress}
                      initial={{ opacity: 0.4 }}
                      animate={{ opacity: 1 }}
                      className="text-[11px] text-accent-glow font-mono-num"
                    >
                      {stage?.progress ?? 0}%
                    </motion.span>
                  )}
                </div>
                {stage?.message && <p className="text-xs text-slate-500 mt-0.5">{stage.message}</p>}
                {status === 'running' && (
                  <div className="w-full h-1.5 bg-base-800 rounded-full mt-2 overflow-hidden relative">
                    <motion.div
                      className="h-full bg-gradient-to-r from-accent-dim via-accent to-accent-glow rounded-full"
                      initial={{ width: 0 }}
                      animate={{ width: `${stage?.progress ?? 0}%` }}
                      transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] as const }}
                    />
                    <div className="absolute inset-0 bg-shimmer-gradient bg-[length:200%_100%] animate-shimmer opacity-30" />
                  </div>
                )}
              </div>
            </motion.div>
          );
        })}
      </div>
    </div>
  );
}

function StageIcon({ status }: { status: string }) {
  const base = 'w-6 h-6 rounded-full flex items-center justify-center shrink-0 z-10 border transition-all duration-300';
  if (status === 'completed') {
    return (
      <div className={`${base} bg-success/20 border-success/50 text-success`}>
        <Check size={13} />
      </div>
    );
  }
  if (status === 'running') {
    return (
      <div className={`${base} bg-accent/20 border-accent/50 text-accent-glow shadow-[0_0_12px_rgba(59,130,246,0.5)]`}>
        <Loader2 size={13} className="animate-spin" />
      </div>
    );
  }
  if (status === 'failed') {
    return (
      <div className={`${base} bg-danger/20 border-danger/50 text-danger`}>
        <X size={13} />
      </div>
    );
  }
  return (
    <div className={`${base} bg-base-800 border-base-600 text-slate-500`}>
      <Clock size={12} />
    </div>
  );
}
