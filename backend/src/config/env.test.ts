import { describe, it, expect } from 'vitest';
import {
  config,
  isGithubAppConfigured,
  isGithubOAuthConfigured,
  isGithubWebhookConfigured,
  isAwsS3Configured,
  isOpenAiConfigured,
  getIntegrationStatus,
} from './env.js';

/**
 * These tests exercise the `isXConfigured()` boolean-gate functions against
 * whatever this sandbox's real `.env` actually contains — per the project's
 * "never fabricate credentials" rule, every optional integration variable is
 * blank in this sandbox's `.env`, so all of these are expected to report
 * `false`/`not_configured`. This test suite intentionally does NOT monkey-
 * patch `config` to simulate a "configured" state (that would require
 * re-importing the module with different env vars, which defeats the
 * module-level singleton `config` object) — instead it asserts the *shape*
 * and *internal consistency* of the integration-status helpers, which is
 * what actually matters for correctness regardless of which sandbox runs it.
 */
describe('integration configuration helpers', () => {
  it('core required config values are loaded and non-empty', () => {
    expect(config.DATABASE_URL).toBeTruthy();
    expect(config.REDIS_URL).toBeTruthy();
    expect(config.JWT_SECRET.length).toBeGreaterThanOrEqual(16);
  });

  it('isGithubAppConfigured requires BOTH app id and a private key (either form)', () => {
    const expected = Boolean(
      config.GITHUB_APP_ID && (config.GITHUB_PRIVATE_KEY || config.GITHUB_PRIVATE_KEY_PATH)
    );
    expect(isGithubAppConfigured()).toBe(expected);
  });

  it('isGithubOAuthConfigured requires BOTH client id and secret', () => {
    const expected = Boolean(config.GITHUB_CLIENT_ID && config.GITHUB_CLIENT_SECRET);
    expect(isGithubOAuthConfigured()).toBe(expected);
  });

  it('isGithubWebhookConfigured requires the webhook secret', () => {
    expect(isGithubWebhookConfigured()).toBe(Boolean(config.GITHUB_WEBHOOK_SECRET));
  });

  it('isAwsS3Configured requires ALL four AWS variables', () => {
    const expected = Boolean(
      config.AWS_REGION && config.AWS_ACCESS_KEY_ID && config.AWS_SECRET_ACCESS_KEY && config.AWS_S3_BUCKET
    );
    expect(isAwsS3Configured()).toBe(expected);
  });

  it('isOpenAiConfigured requires only the API key', () => {
    expect(isOpenAiConfigured()).toBe(Boolean(config.OPENAI_API_KEY));
  });

  it('getIntegrationStatus returns a status object matching each individual helper', () => {
    const status = getIntegrationStatus();
    expect(status).toEqual({
      githubApp: isGithubAppConfigured(),
      githubOAuth: isGithubOAuthConfigured(),
      githubWebhook: isGithubWebhookConfigured(),
      awsS3: isAwsS3Configured(),
      openAi: isOpenAiConfigured(),
    });
  });

  it('never reports an integration as configured when its .env value is blank (no fabrication)', () => {
    // In this sandbox's committed .env.example / dev-recover.sh flow, every
    // external integration credential is deliberately left blank. If this
    // ever flips to `true` without a real credential being set, that would
    // indicate a fabricated/faked "configured" state — exactly what the
    // project's core requirement forbids.
    if (!config.GITHUB_APP_ID) expect(isGithubAppConfigured()).toBe(false);
    if (!config.OPENAI_API_KEY) expect(isOpenAiConfigured()).toBe(false);
    if (!config.AWS_ACCESS_KEY_ID) expect(isAwsS3Configured()).toBe(false);
  });
});
