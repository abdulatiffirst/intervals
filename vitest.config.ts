import { defineConfig } from 'vitest/config'

const common = { testTimeout: 30_000, hookTimeout: 60_000 }
export default defineConfig({
  test: {
    maxWorkers: 4, // most tests run a whole database; more at once is slower, not faster
    projects: [
      { test: { ...common, name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      { test: { ...common, name: 'integration', include: ['tests/integration/**/*.test.ts'], globalSetup: 'tests/template.ts' } },
    ],
  },
})
