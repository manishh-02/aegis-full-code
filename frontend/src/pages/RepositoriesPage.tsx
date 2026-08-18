import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Plus, Lock, Unlock, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { useRepositories, useGithubRepos, useImportRepository } from '../lib/queries';
import { extractErrorMessage } from '../lib/api';

const containerVariants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.05 } },
};
const itemVariants = {
  hidden: { opacity: 0, y: 14, scale: 0.98 },
  show: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.4, ease: [0.16, 1, 0.3, 1] as const } },
};

export function RepositoriesPage() {
  const { data: repos, isLoading, refetch } = useRepositories();
  const [showImport, setShowImport] = useState(false);

  return (
    <div id="repositories-page" className="space-y-5 max-w-6xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-white">Repositories</h1>
          <p className="text-sm text-slate-500 mt-0.5">Connected GitHub repositories under Aegis analysis.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => refetch()} className="aegis-btn-ghost" title="Refresh">
            <RefreshCw size={14} />
          </button>
          <button id="connect-repo-button" onClick={() => setShowImport(true)} className="aegis-btn-primary">
            <Plus size={15} />
            Connect repository
          </button>
        </div>
      </div>

      {isLoading && (
        <div className="flex items-center justify-center py-16 text-slate-500">
          <Loader2 className="animate-spin" size={20} />
        </div>
      )}

      <motion.div
        id="repositories-grid"
        className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
        initial="hidden"
        animate="show"
        variants={containerVariants}
      >
        {repos?.map((repo) => (
          <motion.div key={repo.id} variants={itemVariants} whileHover={{ y: -4 }}>
            <Link
              to={`/repositories/${repo.id}`}
              className="aegis-card aegis-card-hover p-4 block h-full"
            >
              <div className="flex items-start justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">{repo.fullName}</p>
                  <p className="text-xs text-slate-500 mt-1 truncate">{repo.description || 'No description'}</p>
                </div>
                {repo.private ? (
                  <Lock size={14} className="text-slate-500 shrink-0 ml-2" />
                ) : (
                  <Unlock size={14} className="text-slate-500 shrink-0 ml-2" />
                )}
              </div>
              <div className="flex items-center gap-3 mt-3 text-[11px] text-slate-500">
                <span className="font-mono-num">{repo.defaultBranch}</span>
                {repo.language && <span className="px-1.5 py-0.5 rounded bg-base-800">{repo.language}</span>}
                <span
                  className={`px-1.5 py-0.5 rounded ${repo.webhookActive ? 'bg-success/15 text-success' : 'bg-slate-600/15 text-slate-500'}`}
                >
                  webhook {repo.webhookActive ? 'active' : 'inactive'}
                </span>
                {repo.autoRemediation?.autoRemediate && (
                  <span className="px-1.5 py-0.5 rounded bg-violet-glow/15 text-violet-glow flex items-center gap-1">
                    <Sparkles size={9} /> auto-fix
                  </span>
                )}
              </div>
              {repo.stats && (
                <div className="grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-base-700 text-center">
                  <div>
                    <p className="text-sm font-bold text-white font-mono-num">{repo.stats.fileCount}</p>
                    <p className="text-[10px] text-slate-500">files</p>
                  </div>
                  <div>
                    <p className="text-sm font-bold text-white font-mono-num">{repo.stats.totalFindings}</p>
                    <p className="text-[10px] text-slate-500">findings</p>
                  </div>
                  <div>
                    <p className={`text-sm font-bold font-mono-num ${repo.stats.criticalFindings ? 'text-danger' : 'text-white'}`}>
                      {repo.stats.criticalFindings}
                    </p>
                    <p className="text-[10px] text-slate-500">critical</p>
                  </div>
                </div>
              )}
            </Link>
          </motion.div>
        ))}
      </motion.div>

      {!isLoading && (!repos || repos.length === 0) && (
        <div className="aegis-card p-10 text-center">
          <p className="text-slate-400 text-sm">No repositories connected yet.</p>
          <button onClick={() => setShowImport(true)} className="aegis-btn-primary mt-4 mx-auto">
            <Plus size={15} />
            Connect your first repository
          </button>
        </div>
      )}

      <AnimatePresence>
        {showImport && <ImportRepoModal onClose={() => setShowImport(false)} />}
      </AnimatePresence>
    </div>
  );
}

function ImportRepoModal({ onClose }: { onClose: () => void }) {
  const { data: githubRepos, isLoading, isError, error } = useGithubRepos();
  const importRepo = useImportRepository();
  const navigate = useNavigate();

  const onImport = (r: { id: number; full_name: string }) => {
    importRepo.mutate(
      { githubRepoId: r.id, fullName: r.full_name },
      {
        onSuccess: (data) => {
          onClose();
          if (data.autoScan) {
            toast.success(`${r.full_name} imported — scan started automatically`, {
              description: 'You will be taken to the live scan progress page.',
            });
            navigate(`/scans/${data.autoScan.id}`);
          } else {
            toast.success(`${r.full_name} imported`, {
              description: 'Automatic scan could not start — you can trigger one manually from the repository page.',
            });
            navigate(`/repositories/${data.id}`);
          }
        },
        onError: (err) => {
          toast.error('Import failed', { description: extractErrorMessage(err) });
        },
      }
    );
  };

  return (
    <motion.div
      id="import-repo-modal"
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 px-4"
      onClick={onClose}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
    >
      <motion.div
        className="aegis-card w-full max-w-lg max-h-[70vh] overflow-y-auto p-4"
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 8 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] as const }}
      >
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-white">Select a GitHub repository</h3>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-300">
            <X size={16} />
          </button>
        </div>
        <p className="text-xs text-slate-500 mb-3">
          Importing a repository automatically kicks off its first full scan — ingestion, analysis, embedding, and
          (if configured) AI remediation — no extra click needed.
        </p>

        {isLoading && (
          <div className="flex items-center justify-center py-10 text-slate-500">
            <Loader2 className="animate-spin" size={18} />
          </div>
        )}

        {isError && (
          <div className="text-center py-6">
            <p className="text-xs text-danger mb-3">{extractErrorMessage(error)}</p>
            <a href="/api/auth/github" className="aegis-btn-secondary">
              Connect GitHub account
            </a>
          </div>
        )}

        <div className="space-y-1">
          {githubRepos?.map((r: any) => (
            <button
              key={r.id}
              onClick={() => onImport(r)}
              disabled={importRepo.isPending}
              className="w-full flex items-center justify-between px-3 py-2 rounded-md hover:bg-base-800 text-left disabled:opacity-50 transition-colors"
            >
              <span className="text-sm text-slate-300 truncate">{r.full_name}</span>
              {importRepo.isPending && importRepo.variables?.githubRepoId === r.id ? (
                <Loader2 size={14} className="text-accent-glow animate-spin shrink-0" />
              ) : (
                <Plus size={14} className="text-slate-500 shrink-0" />
              )}
            </button>
          ))}
        </div>
      </motion.div>
    </motion.div>
  );
}
