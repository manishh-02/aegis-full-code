import bcrypt from 'bcryptjs';
import { config } from '../config/env.js';
import { AuthenticationError, ConflictError, ValidationError } from '../utils/errors.js';
import {
  createUserWithPassword,
  findUserByEmail,
} from '../db/repositories/userRepository.js';
import {
  storeRefreshToken,
  findValidRefreshToken,
  revokeRefreshToken,
} from '../db/repositories/refreshTokenRepository.js';
import { findUserById } from '../db/repositories/userRepository.js';
import {
  signAccessToken,
  generateRefreshToken,
  hashRefreshToken,
} from './tokenService.js';
import type { User } from '../types/domain.js';
import type { UserWithSecrets } from '../db/repositories/userRepository.js';

export interface AuthResult {
  user: User;
  accessToken: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

/**
 * Strips sensitive fields (currently: `passwordHash`) from a user record
 * before it is ever placed on an `AuthResult` / serialized in an API
 * response. `UserWithSecrets` (returned by `findUserByEmail` /
 * `findUserByGithubId`) must NEVER be sent to the client directly.
 */
function toPublicUser(user: User | UserWithSecrets): User {
  const { passwordHash: _passwordHash, ...publicUser } = user as UserWithSecrets;
  return publicUser;
}

async function issueTokenPair(user: User | UserWithSecrets): Promise<AuthResult> {
  const publicUser = toPublicUser(user);
  const accessToken = signAccessToken({ id: user.id, email: user.email, role: user.role });
  const { raw, hash } = generateRefreshToken();
  const expiresAt = new Date(Date.now() + config.JWT_REFRESH_TOKEN_TTL * 1000);
  await storeRefreshToken({ userId: user.id, tokenHash: hash, expiresAt });
  return { user: publicUser, accessToken, refreshToken: raw, refreshTokenExpiresAt: expiresAt };
}

export async function registerWithPassword(params: {
  email: string;
  password: string;
  name: string;
}): Promise<AuthResult> {
  if (params.password.length < 8) {
    throw new ValidationError('Password must be at least 8 characters');
  }
  const existing = await findUserByEmail(params.email);
  if (existing) {
    throw new ConflictError('An account with this email already exists');
  }
  const passwordHash = await bcrypt.hash(params.password, config.PASSWORD_SALT_ROUNDS);
  const user = await createUserWithPassword({
    email: params.email,
    name: params.name,
    passwordHash,
  });
  return issueTokenPair(user);
}

export async function loginWithPassword(params: {
  email: string;
  password: string;
}): Promise<AuthResult> {
  const user = await findUserByEmail(params.email);
  if (!user || !user.passwordHash) {
    throw new AuthenticationError('Invalid email or password');
  }
  const valid = await bcrypt.compare(params.password, user.passwordHash);
  if (!valid) {
    throw new AuthenticationError('Invalid email or password');
  }
  return issueTokenPair(user);
}

export async function refreshSession(rawRefreshToken: string): Promise<AuthResult> {
  const hash = hashRefreshToken(rawRefreshToken);
  const record = await findValidRefreshToken(hash);
  if (!record) {
    throw new AuthenticationError('Refresh token is invalid or has expired');
  }
  const user = await findUserById(record.user_id);
  if (!user) {
    throw new AuthenticationError('User account no longer exists');
  }
  // Rotate: revoke the used refresh token and issue a new pair.
  await revokeRefreshToken(hash);
  return issueTokenPair(user);
}

export async function logout(rawRefreshToken: string | undefined): Promise<void> {
  if (!rawRefreshToken) return;
  await revokeRefreshToken(hashRefreshToken(rawRefreshToken));
}
