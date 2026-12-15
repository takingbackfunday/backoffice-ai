import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import {
  clerkUserIdForRole,
  countInvoicePaymentsForTransaction,
  countReviewReceipts,
  readReviewStatus,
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

test.describe('review pilot flow (local fixtures, REVIEW_PILOT_ENABLED=1)', () => {
  test.skip(process.env.E2E_REVIEW_ENABLED !== '1', 'Set E2E_REVIEW_ENABLED=1 with REVIEW_PILOT_ENABLED=1 on the local app server')

  test('T15/T28/T31/T32 starts from saved review, applies category group, records rent, keeps personal out and finishes with open items', async ({ page }) => {
    const token = randomUUID().slice(0, 8)
    const fixture = await seedReviewFixture(ownerClerkId, token)
    const openRouterCalls: string[] = []
    page.on('request', request => { if (request.url().includes('openrouter.ai')) openRouterCalls.push(request.url()) })

    await page.goto('/review')
    await expect(page.getByRole('heading', { name: 'Review', exact: true })).toBeVisible()
    await page.getByRole('link', { name: new RegExp(`Review ${token}`) }).click()
    await expect(page.getByRole('heading', { name: `Review ${token}` })).toBeVisible()
    await expect(page.getByText('Selected accounts: 2', { exact: false }).first()).toBeVisible()

    // T15: zero-row account is disclosed honestly.
    const emptyCoverage = page.locator('#coverage').locator('div').filter({ hasText: `Review Empty ${token}` })
    await expect(emptyCoverage.getByText('No bank records in this period.')).toBeVisible()
    await expect(page.locator('#coverage')).toContainText(`Review Checking ${token}`)

    // T32: personal purchase and refund stay in bank history, excluded from business totals.
    await expect(page.getByRole('heading', { name: 'Personal · excluded from business results (2)' })).toBeVisible()
    await expect(page.getByText(`Personal purchase ${token}`)).toBeVisible()
    await expect(page.getByText(`Personal refund ${token}`)).toBeVisible()
    await expect(page.getByText('Personal excluded USD 0.00')).toBeVisible()

    // T28/T31: category group preview, exclusion and commit.
    const groupArticle = page.locator('article').filter({ hasText: `Category group · Bright Cleaning ${token}` })
    await groupArticle.getByRole('button', { name: 'Choose category' }).click()
    await expect(page.getByRole('heading', { name: 'Choose one category for this group' })).toBeVisible()
    await page.getByRole('button', { name: 'Choose a category' }).click()
    await page.getByLabel('Search categories').fill(`Cleaning ${token}`)
    await page.getByLabel('Search categories').press('Enter')
    await expect(page.getByText(`3 of 3 entries · USD -180.00 → Cleaning ${token}`)).toBeVisible()
    await page.getByLabel(`Include Bright Cleaning ${token} on 2031-02-10`).nth(2).uncheck()
    await expect(page.getByText(`2 of 3 entries · USD -120.00 → Cleaning ${token}`)).toBeVisible()
    await page.getByRole('button', { name: 'Apply to 2 entries' }).click()
    await expect(page.getByRole('heading', { name: 'Category receipt' })).toBeVisible()
    await page.getByRole('button', { name: 'Done' }).click()
    await expect.poll(async () => {
      const categories = await readTransactionCategories(fixture.groupTransactionIds)
      return [categories[fixture.groupTransactionIds[0]], categories[fixture.groupTransactionIds[1]], categories[fixture.groupTransactionIds[2]]]
    }).toEqual([fixture.categoryId, fixture.categoryId, null])
    await expect(page.locator('#receipts')).toContainText('Category applied')

    // Rent decision preview -> confirm -> receipt, with no message and no payment on preview.
    const rentArticle = page.locator('article').filter({ hasText: `Rent credit · Rent February ${token}` })
    await rentArticle.getByRole('button', { name: 'Compare rent' }).click()
    await expect(page.getByRole('heading', { name: 'Rent or refundable deposit?' })).toBeVisible()
    await page.getByLabel(new RegExp(`Oak ${token} · Apartment 2`)).check()
    await page.getByLabel('Record rent payment · USD 1200.00').check()
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await expect(page.getByText('Record one payment. Deposit unchanged. No message.')).toBeVisible()
    expect(await countInvoicePaymentsForTransaction(fixture.rentTransactionId)).toBe(0)
    await page.getByRole('button', { name: 'Confirm rent payment' }).click()
    await expect(page.getByRole('heading', { name: 'Decision receipt' })).toBeVisible()
    await expect(page.getByRole('dialog').getByText(`Oak ${token} · Apartment 2: USD 1200.00 rent paid. No one was contacted.`)).toBeVisible()
    await page.getByRole('button', { name: 'Done' }).click()
    expect(await countInvoicePaymentsForTransaction(fixture.rentTransactionId)).toBe(1)
    expect(await countReviewReceipts(fixture.reviewId)).toBe(2)

    // Finish binds preparedVersion; one remaining outlier and the empty account stay honest.
    await page.getByRole('button', { name: 'Finish review' }).first().click()
    await expect(page.getByRole('heading', { name: 'Finish review?' })).toBeVisible()
    await page.getByRole('dialog').getByRole('button', { name: 'Finish with open items' }).click()
    await expect(page.getByRole('button', { name: 'Reopen review' })).toBeVisible()
    await expect(page.getByText('Finished with open items', { exact: false }).first()).toBeVisible()
    await expect.poll(() => readReviewStatus(fixture.reviewId)).toBe('COMPLETED_WITH_OPEN_ITEMS')
    expect(openRouterCalls).toEqual([])
  })

  test('deep link opens the rent credit item directly from an attended link', async ({ page }) => {
    const token = randomUUID().slice(0, 8)
    const fixture = await seedReviewFixture(ownerClerkId, token)
    await page.goto(`/review/${fixture.reviewId}?item=${encodeURIComponent(`rent_credit:${fixture.rentTransactionId}`)}`)
    await expect(page.getByRole('heading', { name: 'Rent or refundable deposit?' })).toBeVisible()
    await expect(page.getByRole('dialog').getByText(`Rent February ${token}`).first()).toBeVisible()
    await page.getByRole('button', { name: 'Not now' }).click()
    await expect(page.getByRole('heading', { name: 'Rent or refundable deposit?' })).toHaveCount(0)
  })
})
