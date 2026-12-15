import { test, expect, type Locator, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import {
  clerkUserIdForRole,
  countInvoicePaymentsForTransaction,
  readTransactionCategories,
  seedReviewFixture,
  upsertPreference,
} from './fixtures/test-db'

let ownerClerkId = ''

test.beforeAll(async () => {
  ownerClerkId = await clerkUserIdForRole('owner')
})

test.beforeEach(async () => {
  await upsertPreference(ownerClerkId, 'property', {
    dashboardCurrency: 'USD',
    aiSettings: { enabled: false, csvMappingValidation: false },
  })
})

async function keyActivate(page: Page, locator: Locator, key = 'Enter') {
  await locator.focus()
  await page.keyboard.press(key)
}

test.describe('review mobile 375px keyboard-only', () => {
  test.skip(process.env.E2E_REVIEW_ENABLED !== '1', 'Set E2E_REVIEW_ENABLED=1 with REVIEW_PILOT_ENABLED=1 on the local app server')

  test('T17 zero horizontal overflow, 44px targets and complete category + rent decision by keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    const token = randomUUID().slice(0, 8)
    const fixture = await seedReviewFixture(ownerClerkId, token)
    await page.goto(`/review/${fixture.reviewId}`)
    await expect(page.getByRole('heading', { name: `Review ${token}` })).toBeVisible()

    async function assertNoOverflow() {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow).toBeLessThanOrEqual(1)
    }
    async function assertTargets(container: Locator) {
      const heights = await container.locator('button:visible').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height))
      expect(heights.length).toBeGreaterThan(0)
      for (const height of heights) expect(height).toBeGreaterThanOrEqual(43.5)
    }
    await assertNoOverflow()
    await assertTargets(page.locator('main'))

    // Category group via keyboard only (focus + Enter/Space, typing, no pointer events).
    const groupArticle = page.locator('article').filter({ hasText: `Category group · Bright Cleaning ${token}` })
    await keyActivate(page, groupArticle.getByRole('button', { name: 'Choose category' }))
    await expect(page.getByRole('heading', { name: 'Choose one category for this group' })).toBeVisible()
    await assertNoOverflow()
    await assertTargets(page.getByRole('dialog'))
    await keyActivate(page, page.getByRole('button', { name: 'Choose a category' }))
    await expect(page.getByLabel('Search categories')).toBeFocused()
    await page.keyboard.type(`Cleaning ${token}`)
    await page.keyboard.press('Enter')
    await expect(page.getByText(`3 of 3 entries · USD -180.00 → Cleaning ${token}`)).toBeVisible()
    await keyActivate(page, page.getByRole('button', { name: 'Apply to 3 entries' }))
    await expect(page.getByRole('heading', { name: 'Category receipt' })).toBeVisible()
    await keyActivate(page, page.getByRole('button', { name: 'Done' }))
    await expect.poll(async () => {
      const categories = await readTransactionCategories(fixture.groupTransactionIds)
      return fixture.groupTransactionIds.map(id => categories[id])
    }).toEqual(fixture.groupTransactionIds.map(() => fixture.categoryId))

    // Rent decision via keyboard only.
    const rentArticle = page.locator('article').filter({ hasText: `Rent credit · Rent February ${token}` })
    await keyActivate(page, rentArticle.getByRole('button', { name: 'Compare rent' }))
    await expect(page.getByRole('heading', { name: 'Rent or refundable deposit?' })).toBeVisible()
    await assertNoOverflow()
    await assertTargets(page.getByRole('dialog'))
    await keyActivate(page, page.getByLabel(new RegExp(`Oak ${token} · Apartment 2`)), 'Space')
    await keyActivate(page, page.getByLabel('Record rent payment · USD 1200.00'), 'Space')
    await keyActivate(page, page.getByRole('button', { name: 'Preview', exact: true }))
    await expect(page.getByText('3. Confirm')).toBeVisible()
    await assertNoOverflow()
    await keyActivate(page, page.getByRole('button', { name: 'Confirm rent payment' }))
    await expect(page.getByRole('heading', { name: 'Decision receipt' })).toBeVisible()
    await keyActivate(page, page.getByRole('button', { name: 'Done' }))
    expect(await countInvoicePaymentsForTransaction(fixture.rentTransactionId)).toBe(1)
    await assertNoOverflow()
  })
})
