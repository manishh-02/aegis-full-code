import crypto from 'crypto';
import { config } from '../config/env.js';
import { UpstreamServiceError, AuthenticationError } from '../utils/errors.js';
import { upsertGithubUser } from '../db/repositories/userRepository.js';
import { storeRefreshToken } from '../db/repositories/refreshTokenRepository.js';
import { upsertGithubConnection } from '../db/repositories/githubConnectionRepository.js';
import { signAccessToken, generateRefreshToken } from './tokenService.js';
import type { AuthResult } from './authService.js';

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_API_BASE = 'https://api.github.com';

export function createOAuthState(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function buildAuthorizeUrl(state: string): string {
  const callbackUrl =
    config.GITHUB_OAUTH_CALLBACK_URL || `${config.PUBLIC_BASE_URL}/api/auth/github/callback`;
  const params = new URLSearchParams({
    client_id: config.GITHUB_CLIENT_ID,
    redirect_uri: callbackUrl,
    scope: 'read:user user:email repo',
    state,
  });
  return `${GITHUB_AUTHORIZE_URL}?${params.toString()}`;
}

interface GithubTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GithubUserResponse {
  id: number;
  login: string;
  name: string | null;
  email: string | null;
  avatar_url: string;
}

interface GithubEmailResponse {
  email: string;
  primary: boolean;
  verified: boolean;
}

async function exchangeCodeForAccessToken(code: string): Promise<string> {
  const response = await fetch(GITHUB_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: config.GITHUB_CLIENT_ID,
      client_secret: config.GITHUB_CLIENT_SECRET,
      code,
    }),
  });

  if (!response.ok) {
    throw new UpstreamServiceError('GitHub OAuth', `token exchange returned HTTP ${response.status}`);
  }
  const data = (await response.json()) as GithubTokenResponse;
  if (!data.access_token) {
    throw new UpstreamServiceError(
      'GitHub OAuth',
      data.error_description ?? data.error ?? 'No access_token returned'
    );
  }
  return data.access_token;
}

async function fetchGithubUser(accessToken: string): Promise<GithubUserResponse> {
  const response = await fetch(`${GITHUB_API_BASE}/user`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json' },
  });
  if (!response.ok) {
    throw new AuthenticationError('Failed to fetch GitHub user profile with the provided token');
  }
  return (await response.json()) as GithubUserResponse;
}

async function fetchPrimaryEmail(accessToken: string): Promise<string | null> {
  const response = await fetch(`${GITHUB_API_BASE}/user/emails`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json' },
  });
  if (!response.ok) return null;
  const emails = (await response.json()) as GithubEmailResponse[];
  const primary = emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified);
  return primary?.email ?? null;
}

export async function exchangeCodeForSession(code: string): Promise<AuthResult> {
  const accessToken = await exchangeCodeForAccessToken(code);
  const githubUser = await fetchGithubUser(accessToken);
  const email = githubUser.email ?? (await fetchPrimaryEmail(accessToken));

  if (!email) {
    throw new UpstreamServiceError(
      'GitHub OAuth',
      'GitHub account has no accessible email address (verify a primary email on GitHub)'
    );
  }

  const user = await upsertGithubUser({
    githubUserId: githubUser.id,
    githubLogin: githubUser.login,
    email,
    name: githubUser.name ?? githubUser.login,
    avatarUrl: githubUser.avatar_url,
  });

  const jwtAccessToken = signAccessToken({ id: user.id, email: user.email, role: user.role });
  const { raw, hash } = generateRefreshToken();
  const expiresAt = new Date(Date.now() + config.JWT_REFRESH_TOKEN_TTL * 1000);
  await storeRefreshToken({ userId: user.id, tokenHash: hash, expiresAt });

  // Persist the GitHub user access token, encrypted at rest, so later
  // repository listing/import/webhook/PR calls can act on the user's behalf
  // without requiring them to re-authenticate.
  await upsertGithubConnection({
    userId: user.id,
    githubAccountLogin: githubUser.login,
    accessToken,
    scopes: ['read:user', 'user:email', 'repo'],
  });

  return { user, accessToken: jwtAccessToken, refreshToken: raw, refreshTokenExpiresAt: expiresAt };
}
