import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// @testing-library/react's auto-cleanup afterEach only self-registers when
// it detects the Jest/Vitest globals API. Since this project intentionally
// runs with `globals: false` (explicit imports everywhere, matching the
// rest of the codebase's style), register cleanup manually so each test
// unmounts its rendered tree instead of accumulating DOM nodes across
// `it.each` cases in the same file.
afterEach(() => {
  cleanup();
});
