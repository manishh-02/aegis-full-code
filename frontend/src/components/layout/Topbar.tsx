import { useNavigate } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { GithubIcon } from '../system/GithubIcon';

export function Topbar() {
  const { user, logout } = useAuthStore();
  const navigate = useNavigate();

  const onLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <header
      id="app-topbar"
      className="h-14 border-b border-base-700 bg-base-900/60 backdrop-blur flex items-center justify-between px-5 shrink-0"
    >
      <div id="topbar-status" className="flex items-center gap-2 text-xs text-slate-500">
        <span className="hidden sm:inline">Autonomous AI Software Engineering &amp; Code Remediation Platform</span>
      </div>

      <div id="topbar-user" className="flex items-center gap-3">
        {user?.githubLogin && (
          <a
            href={`https://github.com/${user.githubLogin}`}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"
          >
            <GithubIcon size={14} />
            {user.githubLogin}
          </a>
        )}
        <div className="w-px h-5 bg-base-700" />
        <div className="flex items-center gap-2">
          {user?.avatarUrl ? (
            <img src={user.avatarUrl} alt={user.name} className="w-7 h-7 rounded-full border border-base-600" />
          ) : (
            <div className="w-7 h-7 rounded-full bg-base-700 flex items-center justify-center text-xs text-slate-300">
              {user?.name?.[0]?.toUpperCase() ?? '?'}
            </div>
          )}
          <span className="text-sm text-slate-300 hidden sm:inline">{user?.name}</span>
        </div>
        <button
          id="logout-button"
          onClick={onLogout}
          className="aegis-btn-ghost !px-2 !py-1.5"
          title="Sign out"
        >
          <LogOut size={15} />
        </button>
      </div>
    </header>
  );
}
