import { defineConfig } from 'vitest/config';

/**
 * Vitest configuration for the Aegis backend.
 *
 * Scope decision: these tests are pure unit / in-process integration tests
 * that do NOT require a live PostgreSQL or Redis connection — they exercise
 * business logic (diff parsing, crypto, JWT, error hierarchy, webhook
 * signature verification, error middleware) directly or via an in-memory
 * Express app built with `supertest`. This keeps `npm test` runnable in any
 * environment (including CI) without needing to stand up real infra first,
 * while still being real tests against real code — nothing here is mocked
 * business logic, only external I/O (DB/Redis/GitHub/S3/OpenAI) is out of
 * scope for this suite and is exercised instead via the project's documented
 * live E2E smoke-test procedure (see docs/PROGRESS.md).
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    globals: false,
    testTimeout: 10_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/db/migrations/**', 'src/types/**'],
    },
  },
});
