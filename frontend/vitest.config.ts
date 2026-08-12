import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * Vitest configuration for the Aegis frontend.
 *
 * Uses jsdom to render real React components with @testing-library/react —
 * these are genuine component-behavior tests (rendered output, user
 * interaction via userEvent), not snapshot-only or mocked-render tests.
 * Network-dependent hooks (useSystemStatus, useScanEvents, etc.) are
 * exercised indirectly through the pure presentational components and
 * Zustand store logic that do not require a live backend connection —
 * full-stack behavior is covered separately by the project's documented
 * live E2E smoke-test procedure (see docs/PROGRESS.md).
 */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    globals: false,
    setupFiles: ['./src/test/setup.ts'],
  },
});
