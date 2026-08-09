import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { config } from '../config/env.js';
import type { AuthenticatedUser } from '../types/domain.js';

export interface AccessTokenPayload {
  sub: string; // user id
  email: string;
  role: string;
}

export function signAccessToken(user: AuthenticatedUser): string {
  const payload: AccessTokenPayload = { sub: user.id, email: user.email, role: user.role };
  return jwt.sign(payload, config.JWT_SECRET, { expiresIn: config.JWT_ACCESS_TOKEN_TTL });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  return jwt.verify(token, config.JWT_SECRET) as AccessTokenPayload;
}

/**
 * Refresh tokens are opaque random strings. We store only a SHA-256 hash in
 * the database (refresh_tokens.token_hash) — the raw token is never
 * persisted, only handed to the client via an httpOnly cookie.
 */
export function generateRefreshToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(48).toString('hex');
  const hash = hashRefreshToken(raw);
  return { raw, hash };
}

export function hashRefreshToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}
