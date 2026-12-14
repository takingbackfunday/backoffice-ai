import { test as setup, expect } from '@playwright/test'
import { clerk, clerkSetup, setupClerkTestingToken } from '@clerk/testing/playwright'
import { mkdirSync } from 'node:fs'
import { authStatePath, requireTestClerkKeys, requireTestUser } from './fixtures/env'

/**
 * Per-role auth storageState fixture using Clerk's testing-token flow against
 * a dedicated Clerk TEST instance. Requires `@clerk/testing` + test-instance
 * keys/accounts (never production). See docs/playwright-e2e.md.
 */
setup('authenticate owner, tenant and fresh owner', async ({ browser, baseURL }) => {
  const { publishableKey, secretKey } = requireTestClerkKeys()
  process.env.CLERK_SECRET_KEY = secretKey
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = publishableKey

  await clerkSetup({ publishableKey, secretKey, dotenv: false })
  mkdirSync('e2e/.auth', { recursive: true })

  for (const role of ['owner', 'tenant', 'fresh'] as const) {
    const email = requireTestUser(role)
    const context = await browser.newContext({ baseURL: baseURL ?? 'http://localhost:3000' })
    const page = await context.newPage()
    await setupClerkTestingToken({ page })
    await page.goto('/sign-in')
    await page.waitForFunction(() => (window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded === true)
    await clerk.signIn({ page, emailAddress: email })
    await page.waitForFunction(() => (window as unknown as { Clerk?: { user?: unknown } }).Clerk?.user != null)
    await expect(page.getByRole('button', { name: /open user menu|account/i }).or(page.locator('[data-clerk-component]')).first())
      .toBeVisible({ timeout: 15_000 }).catch(() => {})
    await context.storageState({ path: authStatePath(role) })
    await context.close()
  }
})
