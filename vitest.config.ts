import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      'node:sqlite': 'node:sqlite',
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    pool: 'forks',
    server: {
      deps: {
        inline: ['node:sqlite'],
        external: ['node:sqlite'],
      },
    },
  },
});
