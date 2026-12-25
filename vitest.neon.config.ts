import { defineConfig } from 'vitest/config';

/** Suites that need a PostgreSQL server. Run them with `npm run test:neon`. */
export default defineConfig({
  test: {
    environment: 'node',
    // As deployed: Better Auth relaxes several checks when this says `test`.
    env: { NODE_ENV: 'production' },
    include: ['tests/neon/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
