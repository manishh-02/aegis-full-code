import { query } from '../pool.js';
import { encryptSecret, decryptSecret } from '../../utils/crypto.js';
import { refreshGithubAccessToken } from '../../services/githubOAuthService.js';
import { logger } from '../../utils/logger.js';

interface ConnectionRow {
  id: string;
  user_id: string;
  github_account_login: string;
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  access_token_expires_at: string | null;
  refresh_token_expires_at: string | null;
  installation_id: string | null;
}

export async function upsertGithubConnection(params: {
  userId: string;
  githubAccountLogin: string;
  accessToken: string;
  refreshToken?: string | null;
  accessTokenExpiresAt?: Date | null;
  refreshTokenExpiresAt?: Date | null;
  scopes?: string[];
}): Promise<void> {
  await query(
    `INSERT INTO github_connections (
       user_id, github_account_login, access_token_encrypted,
       refresh_token_encrypted, access_token_expires_at, refresh_token_expires_at, scopes
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (user_id, github_account_login)
     DO UPDATE SET access_token_encrypted = EXCLUDED.access_token_encrypted,
                    refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
                    access_token_expires_at = EXCLUDED.access_token_expires_at,
                    refresh_token_expires_at = EXCLUDED.refresh_token_expires_at,
                    scopes = EXCLUDED.scopes,
                    updated_at = now()`,
    [
      params.userId,
      params.githubAccountLogin,
      encryptSecret(params.accessToken),
      params.refreshToken ? encryptSecret(params.refreshToken) : null,
      params.accessTokenExpiresAt ?? null,
      params.refreshTokenExpiresAt ?? null,
      params.scopes ?? [],
    ]
  );
}

/**
 * Resolves a usable, non-expired GitHub user access token for `userId`,
 * transparently refreshing it via GitHub's refresh_token grant when the
 * stored access token has expired (or is within a 60s safety margin of
 * expiring) — this is what all scan/ingestion/PR code paths call, so no
 * caller ever has to think about GitHub's 8-hour short-lived token expiry
 * (see migration 0003_github_token_refresh and githubOAuthService.ts).
 *
 * A connection created before short-lived tokens existed (no
 * access_token_expires_at recorded) is treated as never-expiring, matching
 * GitHub's own behavior for OAuth Apps that have not opted into token
 * expiration.
 */
export async function getGithubAccessTokenForUser(userId: string): Promise<string | null> {
  const result = await query<ConnectionRow>(
    `SELECT * FROM github_connections WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1`,
    [userId]
  );
  const row = result.rows[0];
  if (!row?.access_token_encrypted) return null;

  const expiresAt = row.access_token_expires_at ? new Date(row.access_token_expires_at) : null;
  const isExpiredOrExpiringSoon = expiresAt !== null && expiresAt.getTime() - Date.now() < 60_000;

  if (!isExpiredOrExpiringSoon) {
    return decryptSecret(row.access_token_encrypted);
  }

  if (!row.refresh_token_encrypted) {
    // Expired and no refresh token on record — nothing we can do but force
    // the user back through the OAuth flow. Returning the stale token here
    // would just reproduce the exact "401 Bad credentials" bug this repo
    // was built to fix.
    logger.warn(
      { userId },
      'Stored GitHub access token has expired and no refresh token is available — user must reconnect GitHub'
    );
    return null;
  }

  const refreshTokenExpiresAt = row.refresh_token_expires_at
    ? new Date(row.refresh_token_expires_at)
    : null;
  if (refreshTokenExpiresAt !== null && refreshTokenExpiresAt.getTime() < Date.now()) {
    logger.warn(
      { userId },
      'Stored GitHub refresh token has also expired — user must reconnect GitHub'
    );
    return null;
  }

  const refreshToken = decryptSecret(row.refresh_token_encrypted);
  const refreshed = await refreshGithubAccessToken(refreshToken);

  await upsertGithubConnection({
    userId: row.user_id,
    githubAccountLogin: row.github_account_login,
    accessToken: refreshed.accessToken,
    refreshToken: refreshed.refreshToken,
    accessTokenExpiresAt: refreshed.accessTokenExpiresAt,
    refreshTokenExpiresAt: refreshed.refreshTokenExpiresAt,
  });

  logger.info({ userId }, 'Refreshed expired GitHub access token via refresh_token grant');
  return refreshed.accessToken;
}
