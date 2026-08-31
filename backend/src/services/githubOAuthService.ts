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
  refresh_token?: string;
  /** Seconds until the access token expires. Only present when the OAuth
   *  App has short-lived tokens enabled — GitHub made this the DEFAULT for
   *  every OAuth App created after 2026-08-14 ("Rotating tokens for OAuth
   *  apps"), so this must always be handled, not treated as legacy/optional. */
  expires_in?: number;
  refresh_token_expires_in?: number;
  error?: string;
  error_description?: string;
}

interface ExchangedToken {
  accessToken: string;
  refreshToken: string | null;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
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

/**
 * Converts a GitHub token-endpoint response into our internal shape,
 * capturing the short-lived-token fields (`expires_in`, `refresh_token`,
 * `refresh_token_expires_in`) whenever GitHub includes them. GitHub only
 * includes these fields when the OAuth App has "Expire user authorization
 * tokens" enabled — which is now the default for every OAuth App created
 * since 2026-08-14, including this project's own app. When absent (an
 * older OAuth App that opted out), the token is treated as non-expiring,
 * matching GitHub's own semantics.
 */
function toExchangedToken(data: GithubTokenResponse): ExchangedToken {
  const now = Date.now();
  return {
    accessToken: data.access_token as string,
    refreshToken: data.refresh_token ?? null,
    accessTokenExpiresAt:
      typeof data.expires_in === 'number' ? new Date(now + data.expires_in * 1000) : null,
    refreshTokenExpiresAt:
      typeof data.refresh_token_expires_in === 'number'
        ? new Date(now + data.refresh_token_expires_in * 1000)
        : null,
  };
}

async function exchangeCodeForAccessToken(code: string): Promise<ExchangedToken> {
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
  return toExchangedToken(data);
}

/**
 * Exchanges a still-valid refresh_token for a new access/refresh token
 * pair via GitHub's `grant_type=refresh_token` flow. Called transparently
 * by `githubConnectionRepository.getGithubAccessTokenForUser` whenever the
 * stored access token has expired — see migration
 * 0003_github_token_refresh for the columns this relies on.
 */
export async function refreshGithubAccessToken(refreshToken: string): Promise<ExchangedToken> {
  const response = await fetch(GITHUB_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: config.GITHUB_CLIENT_ID,
      client_secret: config.GITHUB_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  });

  if (!response.ok) {
    throw new UpstreamServiceError(
      'GitHub OAuth',
      `token refresh returned HTTP ${response.status}`
    );
  }
  const data = (await response.json()) as GithubTokenResponse;
  if (!data.access_token) {
    throw new UpstreamServiceError(
      'GitHub OAuth',
      data.error_description ?? data.error ?? 'No access_token returned from refresh'
    );
  }
  return toExchangedToken(data);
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
  const exchanged = await exchangeCodeForAccessToken(code);
  const accessToken = exchanged.accessToken;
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
    refreshToken: exchanged.refreshToken,
    accessTokenExpiresAt: exchanged.accessTokenExpiresAt,
    refreshTokenExpiresAt: exchanged.refreshTokenExpiresAt,
    scopes: ['read:user', 'user:email', 'repo'],
  });

  return { user, accessToken: jwtAccessToken, refreshToken: raw, refreshTokenExpiresAt: expiresAt };
}
