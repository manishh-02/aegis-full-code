import { query } from '../pool.js';
import type { User, UserRole } from '../../types/domain.js';

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  avatar_url: string | null;
  role: UserRole;
  github_login: string | null;
  github_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url,
    role: row.role,
    githubLogin: row.github_login,
    createdAt: row.created_at.toISOString(),
  };
}

export interface UserWithSecrets extends User {
  passwordHash: string | null;
}

function mapUserWithSecrets(row: UserRow): UserWithSecrets {
  return { ...mapUser(row), passwordHash: row.password_hash };
}

export async function findUserByEmail(email: string): Promise<UserWithSecrets | null> {
  const result = await query<UserRow>('SELECT * FROM users WHERE email = $1', [
    email.toLowerCase(),
  ]);
  return result.rows[0] ? mapUserWithSecrets(result.rows[0]) : null;
}

export async function findUserById(id: string): Promise<User | null> {
  const result = await query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
  return result.rows[0] ? mapUser(result.rows[0]) : null;
}

export async function findUserByGithubId(githubUserId: number): Promise<UserWithSecrets | null> {
  const result = await query<UserRow>('SELECT * FROM users WHERE github_user_id = $1', [
    githubUserId,
  ]);
  return result.rows[0] ? mapUserWithSecrets(result.rows[0]) : null;
}

export async function createUserWithPassword(params: {
  email: string;
  name: string;
  passwordHash: string;
}): Promise<User> {
  const result = await query<UserRow>(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, $2, $3, 'member')
     RETURNING *`,
    [params.email.toLowerCase(), params.name, params.passwordHash]
  );
  return mapUser(result.rows[0]);
}

export async function upsertGithubUser(params: {
  githubUserId: number;
  githubLogin: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}): Promise<User> {
  const result = await query<UserRow>(
    `INSERT INTO users (email, name, avatar_url, github_login, github_user_id, role)
     VALUES ($1, $2, $3, $4, $5, 'member')
     ON CONFLICT (github_user_id)
     DO UPDATE SET
       name = EXCLUDED.name,
       avatar_url = EXCLUDED.avatar_url,
       github_login = EXCLUDED.github_login,
       updated_at = now()
     RETURNING *`,
    [params.email.toLowerCase(), params.name, params.avatarUrl, params.githubLogin, params.githubUserId]
  );
  return mapUser(result.rows[0]);
}
