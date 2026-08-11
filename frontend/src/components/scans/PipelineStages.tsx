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
            <div key={name} className="flex items-start gap-3 relative">
              {idx < STAGE_ORDER.length - 1 && (
                <div
                  className={`absolute left-[11px] top-6 w-px h-[calc(100%-8px)] ${
                    status === 'completed' ? 'bg-success/50' : 'bg-base-700'
                  }`}
                />
              )}
              <StageIcon status={status} />
              <div className="flex-1 pb-4 min-w-0">
                <div className="flex items-center justify-between">
                  <p className={`text-sm font-medium ${status === 'pending' ? 'text-slate-500' : 'text-slate-200'}`}>
                    {STAGE_LABELS[name]}
                  </p>
                  {status === 'running' && (
                    <span className="text-[11px] text-accent-glow font-mono-num">{stage?.progress ?? 0}%</span>
                  )}
                </div>
                {stage?.message && <p className="text-xs text-slate-500 mt-0.5">{stage.message}</p>}
                {status === 'running' && (
                  <div className="w-full h-1 bg-base-800 rounded-full mt-2 overflow-hidden">
                    <div
                      className="h-full bg-accent transition-all duration-500"
                      style={{ width: `${stage?.progress ?? 0}%` }}
                    />
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StageIcon({ status }: { status: string }) {
  const base = 'w-6 h-6 rounded-full flex items-center justify-center shrink-0 z-10 border';
  if (status === 'completed') {
    return (
      <div className={`${base} bg-success/20 border-success/50 text-success`}>
        <Check size={13} />
      </div>
    );
  }
  if (status === 'running') {
    return (
      <div className={`${base} bg-accent/20 border-accent/50 text-accent-glow`}>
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
