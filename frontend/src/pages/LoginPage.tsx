import { useState, type FormEvent } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ShieldAlert, Loader2, Sparkles, GitBranch, ShieldCheck, GitPullRequest } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { useAuthStore } from '../store/authStore';
import { GithubIcon } from '../components/system/GithubIcon';
import { AnimatedBackground } from '../components/system/AnimatedBackground';
import { DevCredit } from '../components/system/DevCredit';

const FEATURES = [
  { icon: GitBranch, label: 'Connect a repo and scans start automatically' },
  { icon: Sparkles, label: 'AI-generated, context-aware patches via RAG' },
  { icon: ShieldCheck, label: 'Every patch validated in an isolated sandbox' },
  { icon: GitPullRequest, label: 'Real pull requests opened on your behalf' },
];

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const setSession = useAuthStore((s) => s.setSession);
  const navigate = useNavigate();
  const location = useLocation();

  const redirectTo = (location.state as { from?: { pathname: string } } | null)?.from?.pathname ?? '/';

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/auth/login' : '/auth/register';
      const res = await api.post(endpoint, { email, password, name: email.split('@')[0] });
      setSession(res.data.user, res.data.accessToken);
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const onGithubLogin = () => {
    window.location.href = '/api/auth/github';
  };

  return (
    <div id="login-page" className="min-h-screen bg-base-950 relative overflow-hidden flex">
      <AnimatedBackground variant="dense" />

      {/* Left: brand / feature showcase (hidden on small screens) */}
      <div className="hidden lg:flex flex-1 flex-col justify-between p-12 relative z-10">
        <motion.div
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] as const }}
          className="flex items-center gap-2.5"
        >
          <div className="w-10 h-10 rounded-xl bg-accent/15 border border-accent/40 flex items-center justify-center shadow-glow">
            <ShieldAlert size={20} className="text-accent-glow" />
          </div>
          <span className="text-xl font-display font-bold text-white tracking-tight">AEGIS</span>
        </motion.div>

        <div className="max-w-md">
          <motion.h1
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.1, ease: [0.16, 1, 0.3, 1] as const }}
            className="text-4xl xl:text-5xl font-display font-bold text-white leading-[1.1] tracking-tight"
          >
            Autonomous <span className="text-gradient-accent">AI code remediation</span>, end to end.
          </motion.h1>
          <motion.p
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.2, ease: [0.16, 1, 0.3, 1] as const }}
            className="text-slate-400 mt-4 text-sm leading-relaxed"
          >
            Import a GitHub repository and Aegis takes it from there — static analysis, embeddings, AI-driven
            patch generation, sandboxed validation, and a real pull request. No manual babysitting.
          </motion.p>

          <div className="mt-8 space-y-3">
            {FEATURES.map((f, idx) => (
              <motion.div
                key={f.label}
                initial={{ opacity: 0, x: -12 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.5, delay: 0.3 + idx * 0.08, ease: [0.16, 1, 0.3, 1] as const }}
                className="flex items-center gap-3 text-sm text-slate-300"
              >
                <div className="w-8 h-8 rounded-lg bg-base-800 border border-base-700 flex items-center justify-center text-accent-glow shrink-0">
                  <f.icon size={15} />
                </div>
                {f.label}
              </motion.div>
            ))}
          </div>
        </div>

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.8, delay: 0.6 }}
        >
          <DevCredit size="md" />
        </motion.div>
      </div>

      {/* Right: auth card */}
      <div className="flex-1 flex items-center justify-center px-4 py-10 relative z-10">
        <motion.div
          initial={{ opacity: 0, y: 24, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] as const }}
          id="login-card"
          className="w-full max-w-sm"
        >
          <div className="flex flex-col items-center mb-8 lg:hidden">
            <div className="w-12 h-12 rounded-lg bg-accent/15 border border-accent/40 flex items-center justify-center mb-3">
              <ShieldAlert size={24} className="text-accent-glow" />
            </div>
            <h1 className="text-xl font-display font-bold text-white tracking-tight">AEGIS</h1>
            <p className="text-xs text-slate-500 mt-1 text-center">Autonomous AI Software Engineering &amp; Code Remediation</p>
          </div>

          <div className="aegis-card aegis-glass p-6">
            <h2 className="text-base font-display font-semibold text-white mb-1">
              {mode === 'login' ? 'Welcome back' : 'Create your account'}
            </h2>
            <p className="text-xs text-slate-500 mb-5">
              {mode === 'login' ? 'Sign in to continue to your dashboard.' : 'Start remediating your codebase in minutes.'}
            </p>

            <button
              id="github-oauth-button"
              type="button"
              onClick={onGithubLogin}
              className="aegis-btn-secondary w-full mb-4 group"
            >
              <GithubIcon size={16} className="group-hover:scale-110 transition-transform" />
              Continue with GitHub
            </button>

            <div className="flex items-center gap-3 my-4">
              <div className="h-px bg-base-700 flex-1" />
              <span className="text-[11px] text-slate-500 uppercase tracking-wider">or</span>
              <div className="h-px bg-base-700 flex-1" />
            </div>

            <form id="credentials-form" onSubmit={onSubmit} className="space-y-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1" htmlFor="email-input">
                  Email
                </label>
                <input
                  id="email-input"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="aegis-input w-full"
                  placeholder="you@company.com"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1" htmlFor="password-input">
                  Password
                </label>
                <input
                  id="password-input"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="aegis-input w-full"
                  placeholder="••••••••"
                />
              </div>

              {error && (
                <motion.p
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  id="auth-error"
                  className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-md px-3 py-2"
                >
                  {error}
                </motion.p>
              )}

              <button type="submit" disabled={loading} className="aegis-btn-primary w-full mt-2">
                {loading && <Loader2 size={14} className="animate-spin" />}
                {mode === 'login' ? 'Sign in' : 'Create account'}
              </button>
            </form>

            <button
              type="button"
              onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
              className="text-xs text-slate-500 hover:text-slate-300 mt-4 w-full text-center transition-colors"
            >
              {mode === 'login' ? "Don't have an account? Register" : 'Already have an account? Sign in'}
            </button>
          </div>

          <div className="flex lg:hidden justify-center mt-6">
            <DevCredit />
          </div>
        </motion.div>
      </div>
    </div>
  );
}
