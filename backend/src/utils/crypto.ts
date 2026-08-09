import crypto from 'crypto';
import { config } from '../config/env.js';

/**
 * Symmetric encryption at rest for third-party access tokens (e.g. the
 * GitHub OAuth user token stored in github_connections.access_token_encrypted).
 * Key is derived from JWT_SECRET via HKDF-like SHA-256 derivation so no
 * separate encryption key needs to be provisioned — but it means rotating
 * JWT_SECRET invalidates stored tokens (acceptable for this project's scope;
 * documented in docs/ARCHITECTURE.md).
 */
function deriveKey(): Buffer {
  return crypto.createHash('sha256').update(`aegis-token-encryption:${config.JWT_SECRET}`).digest();
}

export function encryptSecret(plaintext: string): string {
  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]).toString('base64');
}

export function decryptSecret(payload: string): string {
  const key = deriveKey();
  const raw = Buffer.from(payload, 'base64');
  const iv = raw.subarray(0, 12);
  const authTag = raw.subarray(12, 28);
  const encrypted = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf-8');
}
