import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Lock, Unlock, Loader2, RefreshCw } from 'lucide-react';
import { useRepositories, useGithubRepos, useImportRepository } from '../lib/queries';
import { extractErrorMessage } from '../lib/api';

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
          <button onClick={() => refetch()} className="aegis-btn-ghost">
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

      <div id="repositories-grid" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {repos?.map((repo) => (
          <Link
            key={repo.id}
            to={`/repositories/${repo.id}`}
            className="aegis-card p-4 hover:border-accent/50 transition-colors"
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
        ))}
      </div>

      {!isLoading && (!repos || repos.length === 0) && (
        <div className="aegis-card p-10 text-center">
          <p className="text-slate-400 text-sm">No repositories connected yet.</p>
          <button onClick={() => setShowImport(true)} className="aegis-btn-primary mt-4 mx-auto">
            <Plus size={15} />
            Connect your first repository
          </button>
        </div>
      )}

      {showImport && <ImportRepoModal onClose={() => setShowImport(false)} />}
    </div>
  );
}

function ImportRepoModal({ onClose }: { onClose: () => void }) {
  const { data: githubRepos, isLoading, isError, error } = useGithubRepos();
  const importRepo = useImportRepository();

  return (
    <div
      id="import-repo-modal"
      className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 px-4"
      onClick={onClose}
    >
      <div className="aegis-card w-full max-w-lg max-h-[70vh] overflow-y-auto p-4" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-sm font-semibold text-white mb-3">Select a GitHub repository</h3>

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
              onClick={() => importRepo.mutate({ githubRepoId: r.id, fullName: r.full_name }, { onSuccess: onClose })}
              disabled={importRepo.isPending}
              className="w-full flex items-center justify-between px-3 py-2 rounded-md hover:bg-base-800 text-left disabled:opacity-50"
            >
              <span className="text-sm text-slate-300 truncate">{r.full_name}</span>
              <Plus size={14} className="text-slate-500 shrink-0" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
