/**
 * Shared Playwright smoke environment checks. The suite refuses production
 * Clerk keys, production URLs and non-disposable databases.
 */
export function requireTestClerkKeys() {
  const publishableKey = process.env.E2E_CLERK_PUBLISHABLE_KEY
  const secretKey = process.env.E2E_CLERK_SECRET_KEY
  if (!publishableKey || !secretKey) {
    throw new Error(
      'Playwright smoke requires E2E_CLERK_PUBLISHABLE_KEY and E2E_CLERK_SECRET_KEY from a Clerk TEST/development instance (never production). See docs/playwright-e2e.md.',
    )
  }
  if (/_live_/.test(publishableKey) || /^sk_live_/.test(secretKey)) {
    throw new Error('Refusing to run Playwright smoke with production/live Clerk keys. Use a Clerk test instance.')
  }
  return { publishableKey, secretKey }
}

export function requireTestUser(role: 'owner' | 'tenant' | 'fresh') {
  const key = {
    owner: 'E2E_OWNER_EMAIL',
    tenant: 'E2E_TENANT_EMAIL',
    fresh: 'E2E_FRESH_USER_EMAIL',
  }[role]
  const value = process.env[key]
  if (!value) {
    throw new Error(
      `Playwright smoke requires ${key} seeded in the Clerk test instance (see docs/playwright-e2e.md).`,
    )
  }
  return value
}

export function requireTestDatabaseUrl() {
  const value = process.env.E2E_DATABASE_URL
  if (!value) {
    throw new Error(
      'Playwright smoke requires E2E_DATABASE_URL pointing to a disposable *_test/_e2e Postgres database (never production). See docs/playwright-e2e.md.',
    )
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('E2E_DATABASE_URL is not a valid URL')
  }
  const disposableName = /^\/[a-z0-9_]+_(test|e2e)$/.test(url.pathname)
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (!disposableName || (!loopback && process.env.E2E_ALLOW_REMOTE_TEST_DB !== '1')) {
    throw new Error(
      'E2E_DATABASE_URL must target a disposable *_test or *_e2e database (loopback, or set E2E_ALLOW_REMOTE_TEST_DB=1 only for an owner-approved staging test DB).',
    )
  }
  return value
}

export function authStatePath(role: 'owner' | 'tenant' | 'fresh') {
  return `e2e/.auth/${role}.json`
}
