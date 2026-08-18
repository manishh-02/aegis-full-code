import { NavLink } from 'react-router-dom';
import { motion } from 'framer-motion';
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
      className="hidden md:flex md:w-60 flex-col border-r border-base-700 bg-base-900/80 backdrop-blur-xl shrink-0 relative"
    >
      <div id="brand-block" className="flex items-center gap-2 px-5 py-5 border-b border-base-700">
        <motion.div
          whileHover={{ rotate: [0, -8, 8, 0] }}
          transition={{ duration: 0.5 }}
          className="w-7 h-7 rounded bg-accent/20 border border-accent/40 flex items-center justify-center shadow-glow"
        >
          <ShieldAlert size={16} className="text-accent-glow" />
        </motion.div>
        <div>
          <p className="text-sm font-display font-bold text-white leading-none tracking-tight">AEGIS</p>
          <p className="text-[10px] text-slate-500 leading-none mt-0.5">AI CODE REMEDIATION</p>
        </div>
      </div>

      <nav id="main-nav" className="flex-1 px-2.5 py-4 space-y-0.5">
        {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) =>
              `group flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-all duration-200 relative overflow-hidden ${
                isActive
                  ? 'bg-accent/15 text-accent-glow border border-accent/30 shadow-[0_0_0_1px_rgba(59,130,246,0.15)]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-base-800 border border-transparent hover:translate-x-0.5'
              }`
            }
            end={to === '/'}
          >
            <Icon size={16} className="transition-transform duration-200 group-hover:scale-110" />
            {label}
          </NavLink>
        ))}
      </nav>

      <div id="connection-indicator" className="px-4 py-3 border-t border-base-700 flex items-center gap-2 text-xs">
        <span className="relative flex h-1.5 w-1.5">
          {connected && (
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-success opacity-75" />
          )}
          <span className={`relative inline-flex rounded-full h-1.5 w-1.5 ${connected ? 'bg-success' : 'bg-danger'}`} />
        </span>
        <span className="text-slate-500">{connected ? 'Realtime connected' : 'Realtime offline'}</span>
      </div>
    </aside>
  );
}
