import { defineConfig } from '@playwright/test'

/**
 * Playwright smoke suite (Stage A). Requires a Clerk TEST/development instance
 * and a disposable test database — never production keys or production data.
 * See docs/playwright-e2e.md.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts/,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'auth-setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'smoke',
      dependencies: ['auth-setup'],
      testMatch: /.*\.spec\.ts/,
      use: { storageState: 'e2e/.auth/owner.json' },
    },
  ],
})
