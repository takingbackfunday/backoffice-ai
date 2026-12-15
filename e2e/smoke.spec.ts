import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { authStatePath } from './fixtures/env'
import {
  clearAiSettingsPreference,
  clerkUserIdForRole,
  countCategoryGroups,
  countInvoicePayments,
  readAiSettingsPreference,
  readPreferenceBusinessType,
  readTransactionWorkspace,
  resetFreshUserClerkId,
  seedT01AssignmentFixture,
  upsertPreference,
} from './fixtures/test-db'

let ownerClerkId = ''
let tenantClerkId = ''
let freshClerkId = ''

test.beforeAll(async () => {
  ownerClerkId = await clerkUserIdForRole('owner')
  tenantClerkId = await clerkUserIdForRole('tenant')
  freshClerkId = await clerkUserIdForRole('fresh')
})

test.beforeEach(async () => {
  // Known owner state for UI smoke tests; AI settings are explicitly disabled.
  await upsertPreference(ownerClerkId, 'property', {
    dashboardCurrency: 'USD',
    aiSettings: { enabled: false, csvMappingValidation: false },
  })
})

// T29: auth boundaries — unauthenticated redirect, tenant pages → /portal, tenant owner API → 403.
test('T29 sign-in/tenant role blocked from /transactions and /api/agent/omni', async ({ browser, baseURL }) => {
  const anon = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  const anonPage = await anon.newPage()
  await anonPage.goto('/transactions')
  await expect(anonPage).toHaveURL(/\/sign-in/)
  await anon.close()

  const tenant = await browser.newContext({ baseURL, storageState: authStatePath('tenant') })
  const tenantPage = await tenant.newPage()
  await tenantPage.goto('/transactions')
  await expect(tenantPage).toHaveURL(/\/portal/)
  const apiRes = await tenant.request.post('/api/agent/omni', {
    data: { question: 'Show my spending', conversationHistory: [] },
    headers: { 'content-type': 'application/json' },
  })
  expect(apiRes.status()).toBe(403)
  expect(await apiRes.json()).toMatchObject({ error: 'Forbidden' })
  await tenant.close()
  expect(tenantClerkId).toBeTruthy()
})

// T13: chat at 375×812, close/reopen transcript persistence, clear.
test('T13 chat overlay fits 375px and transcript persists across close/reopen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.route('**/api/agent/omni', async route => {
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
      body: [
        `data: ${JSON.stringify({ type: 'token', text: 'Smoke chat answer' })}\n\n`,
        `data: ${JSON.stringify({ type: 'done', answer: 'Smoke chat answer' })}\n\n`,
      ].join(''),
    })
  })
  await page.goto('/dashboard')
  await page.getByRole('button', { name: 'Chat with AI about your finances' }).click()
  const dialog = page.getByRole('dialog', { name: 'Chat with AI about your finances' })
  await expect(dialog).toBeVisible()
  const box = await dialog.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(375 + 0.5)
  // The chat panel itself must never clip horizontally at 375px.
  const dialogOverflow = await dialog.evaluate(el => el.scrollWidth - el.clientWidth)
  expect(dialogOverflow).toBeLessThanOrEqual(1)

  await dialog.getByPlaceholder(/What did I spend/i).fill('What did I spend last month?')
  await dialog.getByRole('button', { name: 'Ask', exact: true }).click()
  await expect(dialog.getByText('Smoke chat answer')).toBeVisible()
  const afterAnswerOverflow = await dialog.evaluate(el => el.scrollWidth - el.clientWidth)
  expect(afterAnswerOverflow).toBeLessThanOrEqual(1)

  await dialog.getByRole('button', { name: 'Close chat' }).click()
  await page.getByRole('button', { name: 'Chat with AI about your finances' }).click()
  await expect(page.getByRole('dialog').getByText('Smoke chat answer')).toBeVisible()
  await expect(page.getByRole('dialog').getByText('What did I spend last month?')).toBeVisible()

  await page.getByRole('dialog').getByRole('button', { name: 'Clear' }).click()
  await expect(page.getByRole('dialog').getByText('Smoke chat answer')).toHaveCount(0)
})

// T14: CSV upload with AI disabled sends zero requests to /api/llm/validate-mapping.
test('T14 AI disabled CSV upload sends zero mapping-validation requests', async ({ page }) => {
  const validationRequests: string[] = []
  page.on('request', req => {
    if (req.url().includes('/api/llm/validate-mapping')) validationRequests.push(req.url())
  })
  await page.goto('/upload', { waitUntil: 'networkidle' })
  await page.waitForTimeout(300)
  await page.getByTestId('csv-file-input').setInputFiles('e2e/fixtures/unfamiliar.csv')
  await expect(page.getByTestId('column-mapper-form')).toBeVisible()
  // Manual mapping controls remain usable while AI validation is skipped.
  await expect(page.locator('select').first()).toBeVisible()
  await expect(page.getByTestId('ai-column-help-toggle')).toHaveAttribute('aria-checked', 'false')
  await page.waitForTimeout(500)
  expect(validationRequests).toHaveLength(0)
})

// CSV column help requires one-time consent: absent aiSettings defaults OFF, turning it ON sends a request and persists consent, turning it OFF stops requests.
test('CSV column help defaults OFF on Upload, turns ON only by explicit toggle, then turns OFF', async ({ page }) => {
  await clearAiSettingsPreference(ownerClerkId)
  const validationRequests: string[] = []
  page.on('request', req => {
    if (req.url().includes('/api/llm/validate-mapping')) validationRequests.push(req.url())
  })
  await page.goto('/upload', { waitUntil: 'networkidle' })
  await page.getByTestId('csv-file-input').setInputFiles('e2e/fixtures/unfamiliar.csv')
  await expect(page.getByTestId('column-mapper-form')).toBeVisible()
  const toggle = page.getByTestId('ai-column-help-toggle')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await page.waitForTimeout(500)
  expect(validationRequests).toHaveLength(0)

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect.poll(() => validationRequests.length, { timeout: 15_000 }).toBe(1)
  await expect.poll(() => readAiSettingsPreference(ownerClerkId), { timeout: 15_000 }).toEqual({
    enabled: true,
    csvMappingValidation: true,
  })

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect.poll(() => readAiSettingsPreference(ownerClerkId), { timeout: 15_000 }).toEqual({
    enabled: true,
    csvMappingValidation: false,
  })
  const afterOff = validationRequests.length
  await page.waitForTimeout(500)
  expect(validationRequests).toHaveLength(afterOff)
})

// T01: project assignment on /transactions only assigns project; zero InvoicePayment rows.
test('T01 project assignment on /transactions creates zero InvoicePayment', async ({ page }) => {
  await upsertPreference(ownerClerkId, 'freelance', {
    aiSettings: { enabled: false, csvMappingValidation: false },
  })
  const token = randomUUID().slice(0, 8)
  const f = await seedT01AssignmentFixture(ownerClerkId, token)
  await page.goto('/transactions', { waitUntil: 'networkidle' })
  await page.waitForTimeout(500)
  const row = page.locator(`[data-row-id="${f.transactionId}"]`)
  await expect(row).toBeVisible()
  await row.getByTestId('cell-projectId').click()
  const select = row.locator('select')
  await expect(select).toBeVisible()
  await select.selectOption(f.workspaceId)
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Confirm assignment' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Confirm assignment' }).click()
  await expect(dialog.getByRole('heading', { name: 'Assignment receipt' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect.poll(() => readTransactionWorkspace(f.transactionId), { timeout: 15_000 }).toBe(f.workspaceId)
  expect(await countInvoicePayments(f.invoiceId)).toBe(0)
})

// Dashboard loads with zero console errors.
test('dashboard loads with zero console errors', async ({ page }) => {
  const errors: string[] = []
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  page.on('pageerror', err => errors.push(err.message))
  await page.goto('/dashboard')
  await expect(page.getByText('Ask AI')).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(errors).toEqual([])
})

// T30: setup, refresh on a second device and category reset preserve the chosen type.
test('T30 setup, second-device refresh and reset preserve business type', async ({ browser, baseURL }) => {
  await resetFreshUserClerkId(freshClerkId)
  const first = await browser.newContext({ baseURL, storageState: authStatePath('fresh') })
  const page = await first.newPage()
  await page.goto('/categories')
  await page.getByRole('button', { name: /Rental property \/ landlord/ }).click()
  await page.getByRole('button', { name: 'Set up my categories' }).click()
  const overhead = page.getByRole('button', { name: /Got it/i })
  if (await overhead.isVisible().catch(() => false)) await overhead.click()
  await expect.poll(() => readPreferenceBusinessType(freshClerkId), { timeout: 15_000 }).toBe('property')

  // Second device/context with the same signed-in role sees the same stored type.
  const second = await browser.newContext({ baseURL, storageState: authStatePath('fresh') })
  const page2 = await second.newPage()
  await page2.goto('/categories')
  await expect(page2.getByTestId('category-manager')).toBeVisible()
  await expect(page2.getByText('Schedule E')).toBeVisible()
  await expect(page2.getByText('What kind of work do you do?')).toHaveCount(0)
  await second.close()

  // Category reset keeps the typed choice and re-seeds for that type.
  await page.goto('/categories')
  await page.getByRole('button', { name: /Reset.*choose again/i }).click()
  await page.getByRole('button', { name: 'Yes, reset' }).click()
  await expect.poll(() => readPreferenceBusinessType(freshClerkId), { timeout: 15_000 }).toBe('property')
  await expect.poll(() => countCategoryGroups(freshClerkId), { timeout: 15_000 }).toBeGreaterThan(0)
  await expect(page.getByTestId('category-manager')).toBeVisible()
  await expect(page.getByText('What kind of work do you do?')).toHaveCount(0)
  await first.close()
})
