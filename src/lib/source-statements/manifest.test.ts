import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { eligibleCsvUpload, signDelivery, verifyDelivery } from './manifest'

const ctx = {
  userId: 'owner-id', accountId: 'account-id', currency: 'EUR',
  scope: { id: 'review-id', accountIds: ['account-id', 'second-id'], periodStart: '2026-01-01', periodEnd: '2026-01-31' },
  mapping: { amountCol: 'Value' }, profileHeaders: ['Date', 'Description', 'Value'],
}
const row = { date: '2026-01-12T00:00:00.000Z', amount: -2, description: 'private memo',
  duplicateHash: 'bank-key', occurrence: 0, rawData: { reference: 'raw reference' } }
const file = {
  filename: 'private.csv', source: 'csv', rows: [row, { ...row, occurrence: 1, duplicateHash: 'second-key' }],
  extraction: {
    inputCount: 3, unreadableCount: 1, ordinals: [0, 2], extractionVerified: true,
    declaredPeriodStart: null, declaredPeriodEnd: null, declaredOpeningBalance: null,
    declaredClosingBalance: null, declaredCredits: 0, declaredDebits: null, declaredCurrency: null,
    delimiter: ';', dateFormat: 'YYYY-MM-DD', headerIndex: 2,
  },
}
beforeEach(() => {
  vi.stubEnv('ENCRYPTION_SECRET', 'synthetic-test-only')
  vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '1')
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

it('binds ordered files and ordinals; a fresh preview has a new ID but equivalent evidence', () => {
  const preview = () => signDelivery(ctx, [file, file]).map(sourceManifest => ({ ...file, sourceManifest }))
  const files = preview(), next = preview()
  const first = verifyDelivery(ctx, files, files), repeat = verifyDelivery(ctx, next, next)
  expect(first.files[0].deliveryId).toBe(first.files[1].deliveryId)
  expect(first.files[0].deliveryId).not.toBe(repeat.files[0].deliveryId)
  expect(first.files[0].evidenceDigest).toBe(repeat.files[0].evidenceDigest)
  expect(first.files[0].extraction).toEqual(file.extraction)
  const payload = Buffer.from(files[0].sourceManifest.split('.')[0], 'base64url').toString()
  expect(payload).not.toMatch(/private|raw reference|owner-id|account-id|review-id|synthetic-test-only/)
  for (const changed of [files.slice(1), [files[1], files[0]], [files[0], next[1]], [files[0], files[0]]]) {
    expect(() => verifyDelivery(ctx, changed, changed)).toThrow(/preview/)
  }
})

it('rejects changed scope, owner, currency, mapping, source facts, expiry and token alteration', () => {
  const [sourceManifest] = signDelivery(ctx, [file])
  const submitted = { ...file, sourceManifest }
  const verify = (update = {}, context = {}) => verifyDelivery({ ...ctx, ...context }, [{ ...submitted, ...update }], {})
  for (const context of [{ userId: 'other' }, { accountId: 'other' }, { scope: null }, { profileHeaders: ['Other'] },
    { scope: { ...ctx.scope, periodEnd: '2026-01-30' } }, { currency: 'USD' }, { mapping: { amountCol: 'Debit' } }]) {
    expect(() => verify({}, context)).toThrow(/preview/)
  }
  for (const change of [{ source: 'pdf' }, { filename: 'other' }, { rows: [row] },
    { rows: [{ ...row, date: '2026-01-12T00:00:00+01:00' }, file.rows[1]] },
    { rows: file.rows.toReversed() }, { rows: [{ ...row, rawData: {} }, file.rows[1]] },
    { sourceManifest: `x${sourceManifest}` }, { sourceManifest: sourceManifest.slice(1) }]) {
    expect(() => verify(change)).toThrow(/preview/)
  }
  const edited = { ...submitted, rows: file.rows.map(r => ({ ...r, projectId: 'choice' })) }
  expect(verifyDelivery(ctx, [edited], edited).requestDigest).not.toBe(verifyDelivery(ctx, [submitted], submitted).requestDigest)
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30 * 60_000)
  expect(() => verify()).toThrow(/expired/)
})

it('refuses mismatched currencies, unrepresentable amounts and missing signing configuration at preview', () => {
  expect(() => signDelivery(ctx, [{ ...file, extraction: { ...file.extraction, declaredCurrency: 'GBP' } }])).toThrow(/currency/)
  expect(() => signDelivery(ctx, [{ ...file, rows: [{ ...row, amount: 12.555 }] }])).toThrow(/cent/)
  vi.stubEnv('ENCRYPTION_SECRET', '')
  expect(() => signDelivery(ctx, [file])).toThrow(/unavailable/)
})

it('bounds the whole delivery before parsing, leaving ineligible and disabled previews alone', () => {
  const csv = { source: 'csv', csvText: 'date,amount' }
  expect(eligibleCsvUpload([csv])).toBe(true)
  for (const source of ['excel', 'pdf', undefined]) expect(eligibleCsvUpload([csv, { ...csv, source }])).toBe(false)
  expect(() => eligibleCsvUpload(Array(51).fill(csv))).toThrow(/50 CSVs/)
  expect(() => eligibleCsvUpload([csv, { ...csv, csvText: '€'.repeat(3_000_000) }])).toThrow(/8 MB/)
  expect(() => eligibleCsvUpload([csv, { ...csv, csvText: '\r'.repeat(50_000) }])).toThrow(/lines/)
  vi.stubEnv('SOURCE_STATEMENT_CHECK_ENABLED', '0')
  expect(eligibleCsvUpload([csv])).toBe(false)
})
