import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// axios is mocked so this test exercises ONLY the real Zustand store logic
// (session persistence, state transitions) without making a real network
// call — network behavior against a live backend is covered by the
// project's documented E2E smoke-test procedure.
vi.mock('axios', () => ({
  default: {
    post: vi.fn(),
  },
}));

import axios from 'axios';
import { useAuthStore } from './authStore';

const ACCESS_TOKEN_KEY = 'aegis_access_token';

const testUser = {
  id: 'u1',
  email: 'dev@example.com',
  name: 'Dev User',
  role: 'admin' as const,
  avatarUrl: null,
  githubLogin: null,
  createdAt: new Date().toISOString(),
};

describe('useAuthStore', () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.clearAllMocks();
    useAuthStore.setState({ user: null, accessToken: null, isBootstrapping: true });
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('setSession stores the access token in sessionStorage and updates state', () => {
    useAuthStore.getState().setSession(testUser, 'token-abc');
    expect(sessionStorage.getItem(ACCESS_TOKEN_KEY)).toBe('token-abc');
    expect(useAuthStore.getState().user).toEqual(testUser);
    expect(useAuthStore.getState().accessToken).toBe('token-abc');
    expect(useAuthStore.getState().isBootstrapping).toBe(false);
  });

  it('logout clears sessionStorage and resets user/accessToken to null', async () => {
    useAuthStore.getState().setSession(testUser, 'token-abc');
    (axios.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({});

    await useAuthStore.getState().logout();

    expect(sessionStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it('logout clears local session state even if the server call fails', async () => {
    useAuthStore.getState().setSession(testUser, 'token-abc');
    (axios.post as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('network error'));

    await useAuthStore.getState().logout();

    expect(sessionStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('refresh sets a new session on success', async () => {
    (axios.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { accessToken: 'new-token', user: testUser },
    });

    const token = await useAuthStore.getState().refresh();

    expect(token).toBe('new-token');
    expect(sessionStorage.getItem(ACCESS_TOKEN_KEY)).toBe('new-token');
    expect(useAuthStore.getState().user).toEqual(testUser);
    expect(useAuthStore.getState().isBootstrapping).toBe(false);
  });

  it('refresh clears session and returns null on failure (e.g. expired/missing refresh cookie)', async () => {
    (axios.post as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('401 unauthorized'));

    const token = await useAuthStore.getState().refresh();

    expect(token).toBeNull();
    expect(sessionStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().isBootstrapping).toBe(false);
  });

  it('bootstrap calls refresh only once (guarded by isBootstrapping)', async () => {
    (axios.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: { accessToken: 'boot-token', user: testUser },
    });

    await useAuthStore.getState().bootstrap();
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().accessToken).toBe('boot-token');

    // isBootstrapping is now false, so a second bootstrap() call is a no-op.
    await useAuthStore.getState().bootstrap();
    expect(axios.post).toHaveBeenCalledTimes(1);
  });
});
