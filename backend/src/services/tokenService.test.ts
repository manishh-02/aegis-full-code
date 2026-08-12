import { describe, it, expect } from 'vitest';
import jwt from 'jsonwebtoken';
import {
  signAccessToken,
  verifyAccessToken,
  generateRefreshToken,
  hashRefreshToken,
} from './tokenService.js';
import { config } from '../config/env.js';
import type { AuthenticatedUser } from '../types/domain.js';

const testUser: AuthenticatedUser = {
  id: 'user-123',
  email: 'dev@example.com',
  role: 'admin',
};

describe('signAccessToken / verifyAccessToken', () => {
  it('signs a token that verifies back to the same sub/email/role', () => {
    const token = signAccessToken(testUser);
    const payload = verifyAccessToken(token);
    expect(payload.sub).toBe(testUser.id);
    expect(payload.email).toBe(testUser.email);
    expect(payload.role).toBe(testUser.role);
  });

  it('produces a token that is a real JWT signed with the configured secret', () => {
    const token = signAccessToken(testUser);
    // If this throws, the token was not actually signed with JWT_SECRET.
    expect(() => jwt.verify(token, config.JWT_SECRET)).not.toThrow();
  });

  it('rejects a token signed with a different secret', () => {
    const foreignToken = jwt.sign({ sub: 'x', email: 'x@x.com', role: 'admin' }, 'a-completely-different-secret');
    expect(() => verifyAccessToken(foreignToken)).toThrow();
  });

  it('rejects a tampered token', () => {
    const token = signAccessToken(testUser);
    const tampered = token.slice(0, -2) + (token.slice(-2) === 'AB' ? 'CD' : 'AB');
    expect(() => verifyAccessToken(tampered)).toThrow();
  });

  it('rejects an already-expired token', () => {
    const expired = jwt.sign(
      { sub: testUser.id, email: testUser.email, role: testUser.role },
      config.JWT_SECRET,
      { expiresIn: -10 } // already expired 10 seconds ago
    );
    expect(() => verifyAccessToken(expired)).toThrow();
  });
});

describe('generateRefreshToken / hashRefreshToken', () => {
  it('generates a raw token whose hash matches hashRefreshToken(raw)', () => {
    const { raw, hash } = generateRefreshToken();
    expect(hashRefreshToken(raw)).toBe(hash);
  });

  it('generates a sufficiently long, unpredictable raw token', () => {
    const { raw } = generateRefreshToken();
    expect(raw.length).toBeGreaterThanOrEqual(64); // 48 bytes hex-encoded = 96 chars
    expect(/^[0-9a-f]+$/.test(raw)).toBe(true);
  });

  it('generates different raw tokens on each call', () => {
    const a = generateRefreshToken();
    const b = generateRefreshToken();
    expect(a.raw).not.toBe(b.raw);
    expect(a.hash).not.toBe(b.hash);
  });

  it('hash is deterministic for the same raw input', () => {
    const { raw } = generateRefreshToken();
    expect(hashRefreshToken(raw)).toBe(hashRefreshToken(raw));
  });
});
