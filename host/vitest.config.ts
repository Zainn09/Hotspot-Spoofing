import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Fail on an unhandled rejection rather than passing a broken async path.
    dangerouslyIgnoreUnhandledErrors: false,
  },
});
