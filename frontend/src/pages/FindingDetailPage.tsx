import { useParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Loader2, Sparkles, GitPullRequest, ShieldCheck, ShieldX } from 'lucide-react';
import { toast } from 'sonner';
import { useFinding, useRequestRemediation } from '../lib/queries';
import { extractErrorMessage } from '../lib/api';
import { SeverityBadge, FindingStatusBadge } from '../components/system/Badge';

export function FindingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data: finding, isLoading } = useFinding(id);
  const remediate = useRequestRemediation();

  if (isLoading || !finding) {
    return (
      <div className="flex items-center justify-center py-16 text-slate-500">
        <Loader2 className="animate-spin" size={20} />
      </div>
    );
  }

  const canRemediate = finding.status === 'open' || finding.status === 'failed';

  const onRemediate = () => {
    remediate.mutate(finding.id, {
      onSuccess: () => toast.success('AI remediation started', { description: 'A patch will be generated and validated automatically.' }),
      onError: (err) => toast.error('Failed to start remediation', { description: extractErrorMessage(err) }),
    });
  };

  return (
    <motion.div
      id="finding-detail-page"
      className="space-y-6 max-w-5xl"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] as const }}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <SeverityBadge severity={finding.severity} />
            <FindingStatusBadge status={finding.status} />
            <span className="text-[11px] text-slate-500 uppercase">{finding.category}</span>
            {finding.cwe && <span className="text-[11px] text-slate-500 font-mono-num">{finding.cwe}</span>}
          </div>
          <h1 className="text-lg font-bold text-white mt-2">{finding.title}</h1>
          <p className="text-sm text-slate-500 mt-1 font-mono-num">
            {finding.filePath}:{finding.startLine}-{finding.endLine}
          </p>
        </div>
        {canRemediate && (
          <button
            id="remediate-button"
            onClick={onRemediate}
            disabled={remediate.isPending}
            className="aegis-btn-primary shrink-0"
          >
            {remediate.isPending ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
            Generate remediation
          </button>
        )}
      </div>

      <div className="aegis-card p-4">
        <h2 className="text-sm font-semibold text-slate-200 mb-2">Description</h2>
        <p className="text-sm text-slate-400 leading-relaxed">{finding.description}</p>
        <div className="mt-3 flex items-center gap-4 text-xs text-slate-500">
          <span>Confidence: <span className="text-slate-300 font-mono-num">{Math.round(finding.confidence * 100)}%</span></span>
          <span>Rule: <span className="text-slate-300 font-mono-num">{finding.ruleId}</span></span>
        </div>
      </div>

      {finding.evidence.length > 0 && (
        <div className="aegis-card p-4">
          <h2 className="text-sm font-semibold text-slate-200 mb-3">Code context</h2>
          <div className="space-y-3">
            {finding.evidence.map((ev, idx) => (
              <div key={idx}>
                <p className="text-xs text-slate-500 font-mono-num mb-1">
                  {ev.filePath}:{ev.startLine}-{ev.endLine}
                </p>
                <pre className="bg-base-950 border border-base-700 rounded-md p-3 overflow-x-auto text-xs font-mono-num text-slate-300 leading-relaxed">
                  {ev.snippet}
                </pre>
                {ev.note && <p className="text-xs text-slate-500 mt-1">{ev.note}</p>}
              </div>
            ))}
          </div>
        </div>
      )}

      <AnimatePresence>
        {finding.patch && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            id="patch-panel"
            className="aegis-card p-4"
          >
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
                <GitPullRequest size={15} className="text-accent-glow" />
                Generated patch
              </h2>
              <PatchStatusPill status={finding.patch.status} />
            </div>
            <p className="text-sm text-slate-400 mb-2">{finding.patch.summary}</p>
            <pre className="bg-base-950 border border-base-700 rounded-md p-3 overflow-x-auto text-xs font-mono-num leading-relaxed">
              <DiffView diff={finding.patch.diff} />
            </pre>
            {finding.patch.branchName && (
              <p className="text-xs text-slate-500 mt-2 font-mono-num">branch: {finding.patch.branchName}</p>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {finding.status === 'resolved' && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="aegis-card p-4 border-success/30">
          <div className="flex items-center gap-2 text-success text-sm font-medium">
            <ShieldCheck size={16} />
            Validated and remediated
          </div>
          <p className="text-xs text-slate-500 mt-1">
            The generated patch passed build, tests, and re-analysis, and was submitted as a pull request.
          </p>
        </motion.div>
      )}

      {finding.status === 'failed' && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="aegis-card p-4 border-danger/30">
          <div className="flex items-center gap-2 text-danger text-sm font-medium">
            <ShieldX size={16} />
            Remediation failed validation
          </div>
          <p className="text-xs text-slate-500 mt-1">
            The generated patch did not pass validation. No pull request was created. You may retry remediation.
          </p>
        </motion.div>
      )}
    </motion.div>
  );
}

function PatchStatusPill({ status }: { status: string }) {
  const styles: Record<string, string> = {
    pending: 'border-slate-500/30 text-slate-400 bg-slate-500/10',
    validating: 'border-warn/40 text-warn bg-warn/10',
    passed: 'border-success/40 text-success bg-success/10',
    failed: 'border-danger/40 text-danger bg-danger/10',
    applied: 'border-accent/40 text-accent-glow bg-accent/10',
  };
  return <span className={`aegis-badge border ${styles[status] ?? styles.pending}`}>{status}</span>;
}

function DiffView({ diff }: { diff: string }) {
  return (
    <>
      {diff.split('\n').map((line, idx) => {
        let cls = 'text-slate-400';
        if (line.startsWith('+') && !line.startsWith('+++')) cls = 'text-success bg-success/5';
        else if (line.startsWith('-') && !line.startsWith('---')) cls = 'text-danger bg-danger/5';
        else if (line.startsWith('@@')) cls = 'text-accent-glow';
        return (
          <div key={idx} className={cls}>
            {line || ' '}
          </div>
        );
      })}
    </>
  );
}
