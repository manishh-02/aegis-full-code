import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuthStore } from '../store/authStore';

/**
 * Landing target after the backend completes the GitHub OAuth exchange and
 * redirects back with a short-lived refresh cookie already set. We just need
 * to hit /auth/refresh to mint an access token into memory/session storage.
 */
export function AuthCallbackPage() {
  const navigate = useNavigate();
  const refresh = useAuthStore((s) => s.refresh);

  useEffect(() => {
    refresh().then((token) => {
      navigate(token ? '/' : '/login', { replace: true });
    });
  }, [refresh, navigate]);

  return (
    <div className="flex items-center justify-center h-screen bg-base-950">
      <Loader2 className="animate-spin text-accent" size={24} />
    </div>
  );
}
