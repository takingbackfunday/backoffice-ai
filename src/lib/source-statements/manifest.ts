import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { DomainError, invalid } from '@/lib/domain/errors'
import type { Scope } from '@/lib/domain/scope'
import type { StatementHeaderInput } from '@/lib/domain/statement-header'
import { hashCanonical } from '@/lib/tax-close/snapshot'
import { amountHasUnsupportedPrecision, type CsvExtraction } from './extraction'
import { sourceStatementCheckEnabled } from './flags'

const version = 'csv-v1'
const ttl = 30 * 60_000
export const refreshPreview = () => new DomainError('Statement preview changed or expired. Refresh the preview.', 409, 'STALE_PREVIEW')

type Context = {
  userId: string
  accountId: string
  currency: string
  scope: (Scope & { id: string }) | null
  mapping: Record<string, string | undefined>
  profileHeaders: string[]
}
type Fact = {
  date: string
  description: string
  amount: number
  occurrence?: number
  duplicateHash: string
  rawData: Record<string, string>
}
type File = {
  filename: string
  source?: string
  statementHeader?: StatementHeaderInput | null
  rows: Fact[]
}
type Manifest = {
  parserVersion: string
  deliveryId: string
  expires: number
  contextDigest: string
  fileIndex: number
  fileCount: number
  extraction: CsvExtraction
  evidenceDigest: string
  fileDigest: string
}

// A signed preview proves the submitted CSV facts, not authenticity of the
// export. Do not put file contents, names, account identifiers or memos in it.
function signature(payload: string) {
  const secret = process.env.ENCRYPTION_SECRET
  if (!secret) throw new DomainError('Statement capture is unavailable.', 503, 'CAPTURE_UNAVAILABLE')
  return createHmac('sha256', secret).update(`source-statement:${payload}`).digest()
}

function fileDigest(file: File) {
  return hashCanonical({
    name: file.filename, source: file.source, header: file.statementHeader ?? null,
    rows: file.rows.map(r => [r.date, r.amount, r.description, r.duplicateHash, r.occurrence, r.rawData]),
  })
}

function contextHash(ctx: Context) {
  const scope = ctx.scope && { ...ctx.scope, accountIds: [...ctx.scope.accountIds].sort() }
  return hashCanonical({ ...ctx, scope })
}

export function eligibleCsvUpload(files: { source?: string; csvText: string }[]) {
  if (!sourceStatementCheckEnabled() || !files.every(f => f.source === 'csv')) return false
  // Bound the input before tokenization. Physical lines deliberately give a
  // conservative upper bound for quoted records with embedded line breaks.
  let bytes = 0, lines = 0
  for (const file of files) {
    bytes += Buffer.byteLength(file.csvText)
    if (bytes > 8 * 1024 * 1024 || files.length > 50) throw invalid('Choose up to 50 CSVs totalling at most 8 MB.')
    lines++
    const breaks = /\r\n?|\n/g
    while (lines <= 50_000 && breaks.test(file.csvText)) lines++
    if (lines > 50_000) throw invalid('Choose fewer than 50,000 CSV lines per import.')
  }
  return true
}

export function signDelivery(ctx: Context, files: (File & { extraction: CsvExtraction })[]) {
  const deliveryId = randomUUID()
  const expires = Date.now() + ttl
  const contextDigest = contextHash(ctx)
  return files.map((file, fileIndex) => {
    const { extraction } = file
    if (extraction.declaredCurrency !== null && extraction.declaredCurrency.toUpperCase() !== ctx.currency.toUpperCase()) {
      throw invalid('Statement currency does not match this account.')
    }
    const declared = [extraction.declaredOpeningBalance, extraction.declaredClosingBalance,
      extraction.declaredCredits, extraction.declaredDebits]
    if (declared.some(n => n !== null && (amountHasUnsupportedPrecision(n) || Math.abs(n) >= 1e12)) ||
        file.rows.some(r => amountHasUnsupportedPrecision(r.amount) || Math.abs(r.amount) >= 1e10)) {
      throw invalid('Check the amount columns. Statement amounts must be in range and exact to the cent.')
    }
    if (extraction.declaredPeriodStart && extraction.declaredPeriodEnd && extraction.declaredPeriodStart > extraction.declaredPeriodEnd) {
      throw invalid('Check the statement dates. The closing date is before the opening date.')
    }
    const data: Manifest = {
      parserVersion: version, deliveryId, expires, contextDigest, fileIndex, fileCount: files.length,
      extraction, fileDigest: fileDigest(file),
      evidenceDigest: hashCanonical({
        extraction, currency: ctx.currency,
        rows: file.rows.map(r => [r.date, r.amount, r.description, r.duplicateHash, r.occurrence]),
      }),
    }
    const payload = Buffer.from(JSON.stringify(data)).toString('base64url')
    return `${payload}.${signature(payload).toString('base64url')}`
  })
}

export type SourceDelivery = {
  files: Manifest[]
  requestDigest: string
  accountId: string
  currency: string
}

// Verify under the account lock, using current scope and currency. Missing
// tokens on a legacy request are allowed; a partial/new delivery never is.
export function verifyDelivery(ctx: Context, files: (File & { sourceManifest?: string })[], request: unknown): SourceDelivery {
  const contextDigest = contextHash(ctx)
  let deliveryId: string | undefined
  const verified = files.map((file, i) => {
    const token = file.sourceManifest
    if (!token || file.source !== 'csv' || !/^[\w-]+\.[\w-]{43}$/.test(token)) throw refreshPreview()
    const [payload, mac] = token.split('.')
    if (!timingSafeEqual(Buffer.from(mac), Buffer.from(signature(payload).toString('base64url')))) throw refreshPreview()
    // Only this module can issue a valid, domain-separated payload.
    const data: Manifest = JSON.parse(Buffer.from(payload, 'base64url').toString())
    deliveryId ??= data.deliveryId
    if (data.parserVersion !== version || data.expires <= Date.now() || data.deliveryId !== deliveryId ||
        data.fileIndex !== i || data.fileCount !== files.length || data.contextDigest !== contextDigest ||
        data.fileDigest !== fileDigest(file)) throw refreshPreview()
    return data
  })
  return { files: verified, requestDigest: hashCanonical(request), accountId: ctx.accountId, currency: ctx.currency }
}
