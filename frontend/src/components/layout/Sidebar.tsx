import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard,
  GitBranch,
  ShieldAlert,
  Activity,
  Settings,
  Cpu,
} from 'lucide-react';
import { useSocketConnection } from '../../hooks/useScanEvents';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/repositories', label: 'Repositories', icon: GitBranch },
  { to: '/scans', label: 'Scans', icon: Activity },
  { to: '/findings', label: 'Findings', icon: ShieldAlert },
  { to: '/system', label: 'System', icon: Cpu },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function Sidebar() {
  const connected = useSocketConnection();

  return (
    <aside
      id="app-sidebar"
      className="hidden md:flex md:w-60 flex-col border-r border-base-700 bg-base-900 shrink-0"
    >
      <div id="brand-block" className="flex items-center gap-2 px-5 py-5 border-b border-base-700">
        <div className="w-7 h-7 rounded bg-accent/20 border border-accent/40 flex items-center justify-center">
          <ShieldAlert size={16} className="text-accent-glow" />
        </div>
        <div>
          <p className="text-sm font-bold text-white leading-none tracking-tight">AEGIS</p>
          <p className="text-[10px] text-slate-500 leading-none mt-0.5">AI CODE REMEDIATION</p>
        </div>
      </div>

      <nav id="main-nav" className="flex-1 px-2.5 py-4 space-y-0.5">
        {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) =>
              `flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-accent/15 text-accent-glow border border-accent/30'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-base-800 border border-transparent'
              }`
            }
            end={to === '/'}
          >
            <Icon size={16} />
            {label}
          </NavLink>
        ))}
      </nav>

      <div id="connection-indicator" className="px-4 py-3 border-t border-base-700 flex items-center gap-2 text-xs">
        <span
          className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-success animate-pulse-slow' : 'bg-danger'}`}
        />
        <span className="text-slate-500">{connected ? 'Realtime connected' : 'Realtime offline'}</span>
      </div>
    </aside>
  );
}
