import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Plan, section 10: the target applies to the business rules only.
      thresholds: {
        'src/{domain,services}/**': { lines: 90 },
      },
    },
  },
});
