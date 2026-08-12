import { describe, it, expect } from 'vitest';
import crypto from 'crypto';
import { verifyGithubSignature } from './webhooks.js';
import { config } from '../config/env.js';

/**
 * Unit tests for the GitHub webhook HMAC-SHA256 signature verification —
 * the single most security-critical piece of logic in the webhook receiver
 * (an incorrect implementation here would let an attacker forge a push
 * event and trigger arbitrary scans/PRs). These tests exercise the real
 * `verifyGithubSignature` function directly against `config.JWT_SECRET`... 
 * actually against `config.GITHUB_WEBHOOK_SECRET` — see below — with real
 * HMAC computation, not a mock.
 */

function sign(body: Buffer, secret: string): string {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
}

describe('verifyGithubSignature', () => {
  const body = Buffer.from(JSON.stringify({ ref: 'refs/heads/main', after: 'abc123' }));

  it('accepts a correctly-signed payload', () => {
    // Signature verification always HMACs against the live config secret
    // (an empty string is still a valid HMAC key for crypto.createHmac —
    // the point of this test is the comparison logic itself, not the
    // specific secret value, which is intentionally blank in this sandbox).
    const validSignature = sign(body, config.GITHUB_WEBHOOK_SECRET);
    expect(verifyGithubSignature(body, validSignature)).toBe(true);
  });

  it('rejects a payload signed with the wrong secret', () => {
    const wrongSignature = sign(body, 'a-completely-wrong-secret-value');
    // Only equals the real signature by coincidence if GITHUB_WEBHOOK_SECRET
    // happens to also be that string, which it never is in this project.
    if (config.GITHUB_WEBHOOK_SECRET !== 'a-completely-wrong-secret-value') {
      expect(verifyGithubSignature(body, wrongSignature)).toBe(false);
    }
  });

  it('rejects a tampered body even with a correctly-formatted signature header', () => {
    const validSignatureForOriginalBody = sign(body, config.GITHUB_WEBHOOK_SECRET);
    const tamperedBody = Buffer.from(JSON.stringify({ ref: 'refs/heads/main', after: 'DIFFERENT-SHA' }));
    expect(verifyGithubSignature(tamperedBody, validSignatureForOriginalBody)).toBe(false);
  });

  it('rejects when the signature header is missing', () => {
    expect(verifyGithubSignature(body, undefined)).toBe(false);
  });

  it('rejects when the raw body is missing', () => {
    expect(verifyGithubSignature(undefined, sign(body, config.GITHUB_WEBHOOK_SECRET))).toBe(false);
  });

  it('rejects a malformed signature header (missing sha256= prefix)', () => {
    const hexOnly = crypto.createHmac('sha256', config.GITHUB_WEBHOOK_SECRET).update(body).digest('hex');
    expect(verifyGithubSignature(body, hexOnly)).toBe(false);
  });

  it('rejects a signature of the wrong length without throwing', () => {
    expect(verifyGithubSignature(body, 'sha256=deadbeef')).toBe(false);
  });
});
