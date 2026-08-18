import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Sparkles, Loader2, Save } from 'lucide-react';
import { toast } from 'sonner';
import { useAutoRemediationSettings, useUpdateAutoRemediationSettings } from '../../lib/queries';
import { extractErrorMessage } from '../../lib/api';
import type { AutoRemediationSettings, FindingSeverity } from '../../types/domain';

const SEVERITIES: FindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];

/**
 * Per-repository controls for the automatic remediation pipeline. Backed by
 * GET/PATCH /api/repositories/:id/auto-remediation-settings. This is the
 * "sensible production-safe remediation strategy" configuration surface —
 * lets the user decide whether the pipeline should auto-remediate at all,
 * which severities/confidence qualify, and how many patches/PRs it may
 * open per scan, without touching the always-available manual per-finding
 * remediation flow.
 */
export function AutoRemediationPanel({ repositoryId }: { repositoryId: string }) {
  const { data, isLoading } = useAutoRemediationSettings(repositoryId);
  const update = useUpdateAutoRemediationSettings(repositoryId);
  const [draft, setDraft] = useState<AutoRemediationSettings | null>(null);

  useEffect(() => {
    if (data) setDraft(data);
  }, [data]);

  if (isLoading || !draft) {
    return (
      <div className="aegis-card p-4 flex items-center justify-center py-10 text-slate-500">
        <Loader2 className="animate-spin" size={18} />
      </div>
    );
  }

  const dirty = data && JSON.stringify(data) !== JSON.stringify(draft);

  const onSave = () => {
    if (!draft) return;
    update.mutate(draft, {
      onSuccess: () => toast.success('Auto-remediation settings saved'),
      onError: (err) => toast.error('Failed to save settings', { description: extractErrorMessage(err) }),
    });
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      id="auto-remediation-settings-panel"
      className="aegis-card p-4"
    >
      <div className="flex items-center justify-between mb-1">
        <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
          <Sparkles size={14} className="text-violet-glow" />
          Automatic remediation
        </h2>
        <label className="relative inline-flex items-center cursor-pointer">
          <input
            type="checkbox"
            className="sr-only peer"
            checked={draft.autoRemediate}
            onChange={(e) => setDraft({ ...draft, autoRemediate: e.target.checked })}
          />
          <div className="w-9 h-5 bg-base-700 peer-checked:bg-accent rounded-full transition-colors peer-focus:ring-2 peer-focus:ring-accent/40" />
          <div className="absolute left-0.5 top-0.5 w-4 h-4 bg-white rounded-full transition-transform peer-checked:translate-x-4" />
        </label>
      </div>
      <p className="text-xs text-slate-500 mb-4">
        When enabled, qualifying findings from each new scan are automatically remediated, validated in a sandbox,
        and — if they pass — submitted as a pull request. Manual remediation always stays available regardless of
        this setting.
      </p>

      <div className={`space-y-4 transition-opacity ${draft.autoRemediate ? '' : 'opacity-40 pointer-events-none'}`}>
        <div>
          <label className="block text-xs text-slate-400 mb-1.5">Minimum severity to auto-remediate</label>
          <div className="flex flex-wrap gap-1.5">
            {SEVERITIES.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setDraft({ ...draft, autoRemediateMinSeverity: s })}
                className={`aegis-badge border transition-colors ${
                  draft.autoRemediateMinSeverity === s
                    ? 'border-accent/50 bg-accent/15 text-accent-glow'
                    : 'border-base-600 text-slate-500 hover:text-slate-300'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="flex justify-between text-xs text-slate-400 mb-1.5">
            <span>Minimum AI confidence</span>
            <span className="font-mono-num text-slate-300">{Math.round(draft.autoRemediateMinConfidence * 100)}%</span>
          </label>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={draft.autoRemediateMinConfidence}
            onChange={(e) => setDraft({ ...draft, autoRemediateMinConfidence: Number(e.target.value) })}
            className="w-full accent-accent"
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1.5">Max auto-remediations / scan</label>
            <input
              type="number"
              min={0}
              max={100}
              value={draft.maxAutoRemediationsPerScan}
              onChange={(e) => setDraft({ ...draft, maxAutoRemediationsPerScan: Number(e.target.value) })}
              className="aegis-input w-full"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1.5">Max auto-PRs / scan</label>
            <input
              type="number"
              min={0}
              max={50}
              disabled={!draft.autoPrEnabled}
              value={draft.maxAutoPrsPerScan}
              onChange={(e) => setDraft({ ...draft, maxAutoPrsPerScan: Number(e.target.value) })}
              className="aegis-input w-full disabled:opacity-40"
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.autoPrEnabled}
            onChange={(e) => setDraft({ ...draft, autoPrEnabled: e.target.checked })}
            className="rounded border-base-600 bg-base-900 text-accent focus:ring-accent/40"
          />
          Automatically open pull requests for validated patches
        </label>
      </div>

      <div className="flex justify-end mt-4 pt-4 border-t border-base-700">
        <button
          onClick={onSave}
          disabled={!dirty || update.isPending}
          className="aegis-btn-primary !py-1.5 !px-3 text-xs"
        >
          {update.isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
          Save changes
        </button>
      </div>
    </motion.div>
  );
}
