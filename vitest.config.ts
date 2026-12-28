import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'core',
          environment: 'node',
          include: ['core/**/*.test.ts', 'tests/acceptance/**/*.test.ts', 'contracts/**/*.test.ts']
        }
      },
      {
        test: {
          name: 'app',
          environment: 'node',
          include: ['app/main/**/*.test.ts', 'app/shared/**/*.test.ts', 'app/renderer/src/lib/**/*.test.ts', 'engines/**/*.test.ts', 'scripts/**/*.test.ts']
        }
      },
      {
        test: {
          name: 'e2e',
          environment: 'node',
          include: ['e2e/**/*.test.ts'],
          testTimeout: 30_000
        }
      }
    ]
  }
})
