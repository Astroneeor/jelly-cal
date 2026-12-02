import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // The Postgres suite only runs when scripts/pgtest-v2.sh provides PGTEST_URL.
    exclude: process.env.PGTEST_URL ? [] : ['test/**/*.pg.test.ts'],
    testTimeout: 15_000,
  },
});
