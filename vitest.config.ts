import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/server/test/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    coverage: {
      provider: 'v8',
      include: [
        'apps/server/src/engine/delay.ts',
        'apps/server/src/engine/bubbles.ts',
        'apps/server/src/engine/review.ts',
        'apps/server/src/engine/antiDesign.ts',
        'apps/server/src/state/mood.ts',
        'apps/server/src/state/retrieval.ts',
        'apps/server/src/state/relation.ts',
        'apps/server/src/persona/region.ts',
        'apps/server/src/persona/stage.ts',
        'apps/server/src/llm/json.ts',
      ],
      reporter: ['text', 'json-summary', 'html'],
      reportsDirectory: 'artifacts/coverage',
      thresholds: { lines: 70, functions: 70, statements: 70 },
    },
  },
});
