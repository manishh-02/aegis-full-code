import { create } from 'zustand';
import axios from 'axios';
import type { User } from '../types/domain';

interface AuthState {
  user: User | null;
  accessToken: string | null;
  isBootstrapping: boolean;
  setSession: (user: User, accessToken: string) => void;
  logout: () => Promise<void> | void;
  bootstrap: () => Promise<void>;
  refresh: () => Promise<string | null>;
}

const ACCESS_TOKEN_KEY = 'aegis_access_token';

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  accessToken: sessionStorage.getItem(ACCESS_TOKEN_KEY),
  isBootstrapping: true,

  setSession: (user, accessToken) => {
    sessionStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
    set({ user, accessToken, isBootstrapping: false });
  },

  logout: async () => {
    try {
      await axios.post('/api/auth/logout', {}, { withCredentials: true });
    } catch {
      // ignore
    }
    sessionStorage.removeItem(ACCESS_TOKEN_KEY);
    set({ user: null, accessToken: null, isBootstrapping: false });
  },

  refresh: async () => {
    try {
      const res = await axios.post(
        '/api/auth/refresh',
        {},
        { withCredentials: true }
      );
      const { accessToken, user } = res.data as { accessToken: string; user: User };
      sessionStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
      set({ user, accessToken, isBootstrapping: false });
      return accessToken;
    } catch {
      sessionStorage.removeItem(ACCESS_TOKEN_KEY);
      set({ user: null, accessToken: null, isBootstrapping: false });
      return null;
    }
  },

  bootstrap: async () => {
    if (!get().isBootstrapping) return;
    await get().refresh();
  },
}));
