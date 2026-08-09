import { useState, type FormEvent } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { ShieldAlert, Loader2 } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { useAuthStore } from '../store/authStore';
import { GithubIcon } from '../components/system/GithubIcon';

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
    <div id="login-page" className="min-h-screen bg-base-950 flex items-center justify-center px-4 relative overflow-hidden">
      <div className="absolute inset-0 opacity-[0.03] pointer-events-none">
        <div className="absolute inset-0 bg-[linear-gradient(rgba(59,130,246,0.5)_1px,transparent_1px),linear-gradient(90deg,rgba(59,130,246,0.5)_1px,transparent_1px)] bg-[size:32px_32px]" />
      </div>

      <div id="login-card" className="w-full max-w-sm relative z-10">
        <div className="flex flex-col items-center mb-8">
          <div className="w-12 h-12 rounded-lg bg-accent/15 border border-accent/40 flex items-center justify-center mb-3">
            <ShieldAlert size={24} className="text-accent-glow" />
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">AEGIS</h1>
          <p className="text-xs text-slate-500 mt-1">Autonomous AI Software Engineering &amp; Code Remediation</p>
        </div>

        <div className="aegis-card p-6">
          <button
            id="github-oauth-button"
            type="button"
            onClick={onGithubLogin}
            className="aegis-btn-secondary w-full mb-4"
          >
            <GithubIcon size={16} />
            Continue with GitHub
          </button>

          <div className="flex items-center gap-3 my-4">
            <div className="h-px bg-base-700 flex-1" />
            <span className="text-[11px] text-slate-500 uppercase">or</span>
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
              <p id="auth-error" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-md px-3 py-2">
                {error}
              </p>
            )}

            <button type="submit" disabled={loading} className="aegis-btn-primary w-full mt-2">
              {loading && <Loader2 size={14} className="animate-spin" />}
              {mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          <button
            type="button"
            onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
            className="text-xs text-slate-500 hover:text-slate-300 mt-4 w-full text-center"
          >
            {mode === 'login' ? "Don't have an account? Register" : 'Already have an account? Sign in'}
          </button>
        </div>
      </div>
    </div>
  );
}
