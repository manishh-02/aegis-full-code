import { describe, it, expect } from 'vitest';
import { encryptSecret, decryptSecret } from './crypto.js';

describe('encryptSecret / decryptSecret', () => {
  it('round-trips a plaintext string through encrypt then decrypt', () => {
    const plaintext = 'gho_1234567890abcdefTESTTOKENnotreal';
    const encrypted = encryptSecret(plaintext);
    expect(encrypted).not.toBe(plaintext);
    const decrypted = decryptSecret(encrypted);
    expect(decrypted).toBe(plaintext);
  });

  it('produces different ciphertext for the same plaintext on repeated calls (random IV)', () => {
    const plaintext = 'same-secret-value';
    const a = encryptSecret(plaintext);
    const b = encryptSecret(plaintext);
    expect(a).not.toBe(b);
    expect(decryptSecret(a)).toBe(plaintext);
    expect(decryptSecret(b)).toBe(plaintext);
  });

  it('handles an empty string', () => {
    const encrypted = encryptSecret('');
    expect(decryptSecret(encrypted)).toBe('');
  });

  it('handles unicode content', () => {
    const plaintext = '你好, world! emoji test';
    const encrypted = encryptSecret(plaintext);
    expect(decryptSecret(encrypted)).toBe(plaintext);
  });

  it('throws when the ciphertext has been tampered with (auth tag mismatch)', () => {
    const encrypted = encryptSecret('a secret token');
    const raw = Buffer.from(encrypted, 'base64');
    // Flip a byte in the encrypted payload region (after iv(12) + authTag(16)).
    raw[raw.length - 1] ^= 0xff;
    const tampered = raw.toString('base64');
    expect(() => decryptSecret(tampered)).toThrow();
  });
});
