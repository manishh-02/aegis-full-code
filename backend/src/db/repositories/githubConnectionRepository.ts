import { query } from '../pool.js';
import { encryptSecret, decryptSecret } from '../../utils/crypto.js';

interface ConnectionRow {
  id: string;
  user_id: string;
  github_account_login: string;
  access_token_encrypted: string | null;
  installation_id: string | null;
}

export async function upsertGithubConnection(params: {
  userId: string;
  githubAccountLogin: string;
  accessToken: string;
  scopes?: string[];
}): Promise<void> {
  await query(
    `INSERT INTO github_connections (user_id, github_account_login, access_token_encrypted, scopes)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, github_account_login)
     DO UPDATE SET access_token_encrypted = EXCLUDED.access_token_encrypted,
                    scopes = EXCLUDED.scopes,
                    updated_at = now()`,
    [params.userId, params.githubAccountLogin, encryptSecret(params.accessToken), params.scopes ?? []]
  );
}

export async function getGithubAccessTokenForUser(userId: string): Promise<string | null> {
  const result = await query<ConnectionRow>(
    `SELECT * FROM github_connections WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1`,
    [userId]
  );
  const row = result.rows[0];
  if (!row?.access_token_encrypted) return null;
  return decryptSecret(row.access_token_encrypted);
}
