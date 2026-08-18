import { motion } from 'framer-motion';
import { useAuthStore } from '../store/authStore';
import { DevCredit } from '../components/system/DevCredit';

const fadeUp = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.4, ease: [0.16, 1, 0.3, 1] as const } },
};

export function SettingsPage() {
  const { user } = useAuthStore();

  return (
    <div id="settings-page" className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-lg font-bold text-white">Settings</h1>
        <p className="text-sm text-slate-500 mt-0.5">Account and integration settings.</p>
      </div>

      <motion.div initial="hidden" animate="show" variants={fadeUp} className="aegis-card p-4">
        <h2 className="text-sm font-semibold text-slate-200 mb-3">Profile</h2>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between py-1.5 border-b border-base-700">
            <span className="text-slate-500">Name</span>
            <span className="text-slate-300">{user?.name}</span>
          </div>
          <div className="flex justify-between py-1.5 border-b border-base-700">
            <span className="text-slate-500">Email</span>
            <span className="text-slate-300">{user?.email}</span>
          </div>
          <div className="flex justify-between py-1.5 border-b border-base-700">
            <span className="text-slate-500">Role</span>
            <span className="text-slate-300 uppercase text-xs">{user?.role}</span>
          </div>
          <div className="flex justify-between py-1.5">
            <span className="text-slate-500">GitHub</span>
            <span className="text-slate-300">{user?.githubLogin ?? 'Not connected'}</span>
          </div>
        </div>
      </motion.div>

      <motion.div initial="hidden" animate="show" variants={fadeUp} transition={{ delay: 0.05 }} className="aegis-card p-4">
        <h2 className="text-sm font-semibold text-slate-200 mb-2">GitHub integration</h2>
        <p className="text-xs text-slate-500 mb-3">
          Connect your GitHub account to import repositories and enable webhook-driven scans.
        </p>
        <a href="/api/auth/github" className="aegis-btn-secondary">
          {user?.githubLogin ? 'Reconnect GitHub' : 'Connect GitHub'}
        </a>
      </motion.div>

      <motion.p
        initial="hidden"
        animate="show"
        variants={fadeUp}
        transition={{ delay: 0.1 }}
        className="text-center pt-2"
      >
        <span className="text-xs text-slate-600 block mb-1">Aegis is an independent project</span>
        <DevCredit size="md" />
      </motion.p>
    </div>
  );
}
