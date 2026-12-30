import { authedRoute } from '@/lib/api-handler'
import { requireReviewPilot, statementIntervalCoverageEnabled } from '@/lib/domain/review-pilot'
import { reviewScope } from '@/lib/domain/scope'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { isMappingComplete, processCSV } from '@/lib/csv-processor'
import { ok, badRequest, notFound } from '@/lib/api-response'
import type { CsvMapping } from '@/lib/csv-processor'
import { categorizeRows } from '@/lib/rules/categorize-batch'
import { loadUserRules } from '@/lib/rules/user-rules'
import { importHistory } from '@/lib/dedup'
import { lockedThrough } from '@/lib/period-locks/guard'
import { planPreview } from '@/lib/import-preview'
import { assignmentSelect, getUserBusinessType } from '@/lib/business-type'
import { assignableProjectIds, canAssignProject } from '@/lib/assignments'
import { assertActiveAccount } from '@/lib/accounts'
import { eligibleCsvUpload, signDelivery } from '@/lib/source-statements/manifest'
import { sourceStatementCheckEnabled } from '@/lib/source-statements/flags'
import { money, sum } from '@/lib/money'
import type { CsvExtraction } from '@/lib/source-statements/extraction'
import type { FilePreviewMeta } from '@/types'
import { invalid } from '@/lib/domain/errors'
import { StatementHeaderInputSchema } from '@/lib/domain/statement-header'

const MappingSchema = z.object({
  dateCol: z.string(),
  descCol: z.string(),
  amountMode: z.enum(['single', 'split']).optional(),
  amountCol: z.string().optional(),
  debitCol: z.string().optional(),
  creditCol: z.string().optional(),
  dateFormat: z.string().optional(),
  amountSign: z.enum(['normal', 'inverted']),
  notesCol: z.string().optional(),
}).refine(isMappingComplete, { message: 'Mapping is missing required amount column(s)' })

const UploadFileSchema = z.object({
  filename: z.string().min(1),
  csvText: z.string().min(1),
  source: z.enum(['csv', 'excel', 'pdf']).optional(),
})

const UploadBodySchema = z.object({
  reviewId: z.string().min(1).optional(),
  accountId: z.string().min(1),
  mapping: MappingSchema,
  files: z.array(UploadFileSchema).min(1).optional(),
  csvText: z.string().min(1).optional(),
}).refine(
  (d) => d.files || d.csvText,
  { message: 'Either files or csvText is required' }
)

export const POST = authedRoute<void, z.infer<typeof UploadBodySchema>>({
  bodySchema: UploadBodySchema,
  handler: async ({ userId, body }) => {
    const { accountId, mapping, reviewId } = body
    if (reviewId) requireReviewPilot()
    const scope = reviewId ? (await reviewScope(prisma, userId, reviewId)).scope : null
    if (scope && !scope.accountIds.includes(accountId)) return badRequest('Choose an account in this review.')
    const files = body.files ?? [{ filename: 'upload.csv', csvText: body.csvText! }]

    const account = await prisma.account.findFirst({ where: { id: accountId, userId } })
    if (!account) return notFound('Account not found or does not belong to you')
    // Previewing into an archived destination is new activity: reject here,
    // and again under lock at commit if it is archived in between.
    assertActiveAccount(account)

    // Process each file and accumulate rows
    const capture = eligibleCsvUpload(files)
    const extractions: CsvExtraction[] = []
    let profileHeaders: string[] | undefined
    const perFile: FilePreviewMeta[] = []
    const parsedFiles = []
    const allErrors: string[] = []
    const reconciliations: ({ filename: string } & NonNullable<ReturnType<typeof processCSV>['reconciliation']>)[] = []
    let totalParsed = 0
    let totalSkipped = 0

    for (const file of files) {
      const result = processCSV(file.csvText, mapping as CsvMapping, accountId, capture)
      if (capture) {
        if (!result.extraction || !result.profileHeaders) throw invalid('Check your CSV mapping and refresh the preview.')
        profileHeaders ??= result.profileHeaders
        extractions.push(result.extraction)
      }
      perFile.push({ filename: file.filename, rowCount: result.totalParsed, unreadable: result.skippedCount,
        ...(statementIntervalCoverageEnabled() && { statementHeader: result.statementHeader }) })
      parsedFiles.push(result.rows)
      allErrors.push(...result.errors.map(e => `File ${perFile.length}: ${e}`))
      if (result.reconciliation) reconciliations.push({ filename: file.filename, ...result.reconciliation })
      totalParsed += result.totalParsed
      totalSkipped += result.skippedCount
    }

    const [history, through] = await Promise.all([importHistory(prisma, accountId, parsedFiles.flat()), lockedThrough(prisma, userId)])
    const allRows = parsedFiles.flatMap((rows, fileIndex) => {
      const candidates = history.reconcile(rows)
      return candidates.map(row => ({ ...row, fileIndex, filename: files[fileIndex].filename }))
    })

    // Run categorization rules
    const [userRules, businessType, projects] = await Promise.all([
      loadUserRules(userId),
      getUserBusinessType(userId),
      prisma.project.findMany({ where: { userId, isActive: true }, select: assignmentSelect, orderBy: { name: 'asc' } }),
    ])
    const baseRows = allRows.map((row) => ({
      description: row.description,
      notes: row.notes ?? null,
      amount: row.amount,
      currency: account.currency,
      accountName: account.name,
      date: row.date.toISOString(),
      duplicateHash: row.duplicateHash,
    }))
    const categorized = categorizeRows(baseRows, userRules)
    const allowedProjectIds = assignableProjectIds(businessType, projects)
    let skippedAssignmentRuleCount = 0

    // Resolve category names → IDs
    const payeeIds = [...new Set(categorized.flatMap(row => row.suggestedPayeeId ? [row.suggestedPayeeId] : []))]
    const [allCategories, payees] = await Promise.all([
      prisma.category.findMany({ where: { userId }, select: { id: true, name: true } }),
      payeeIds.length ? prisma.payee.findMany({
        where: { userId, id: { in: payeeIds } }, select: { id: true, name: true },
      }) : [],
    ])
    const payeeNames = new Map(payees.map(p => [p.id, p.name]))
    const categoryNameMap = new Map<string, string>(
      allCategories.map((c) => [c.name.toLowerCase(), c.id])
    )

    const preview = planPreview(categorized.map((row, i) => {
      const resolvedCategoryId =
        row.suggestedCategoryId ??
        (row.suggestedCategory ? (categoryNameMap.get(row.suggestedCategory.toLowerCase()) ?? null) : null)
      const resolvedPayeeId = row.suggestedPayeeId && payeeNames.has(row.suggestedPayeeId) ? row.suggestedPayeeId : null
      const originalRow = allRows[i] // categorizeRows preserves order
      // A rule may point at a destination that is not valid for this owner's
      // business type (e.g. a legacy property rule in personal mode). Skip the
      // assignment suggestion so the import succeeds with the row undecided.
      const skippedAssignment = !!row.suggestedProjectId && !allowedProjectIds.has(row.suggestedProjectId)
      if (skippedAssignment) skippedAssignmentRuleCount++

      return {
        date: row.date,
        amount: row.amount,
        description: row.description,
        notes: originalRow?.notes ?? null,
        duplicateHash: row.duplicateHash,
        occurrence: originalRow.occurrence,
        baseHash: originalRow.baseHash,
        storedCount: originalRow.existingCount,
        locked: !!through && row.date.slice(0, 10) <= through,
        isDuplicate: false,
        fileIndex: originalRow.fileIndex,
        rawData: originalRow?.rawData ?? {},
        filename: originalRow?.filename,
        suggestedCategory: row.suggestedCategory || null,
        suggestedCategoryId: resolvedCategoryId,
        suggestedProjectId: skippedAssignment ? null : row.suggestedProjectId,
        payeeId: resolvedPayeeId,
        suggestedPayeeId: resolvedPayeeId,
        suggestedPayeeName: resolvedPayeeId ? payeeNames.get(resolvedPayeeId) : null,
        suggestionConfidence: row.suggestionConfidence,
        matchedRuleId: row.matchedRuleId,
      }
    }))

    if (capture) {
      const manifests = signDelivery({ userId, accountId, currency: account.currency, scope, mapping, profileHeaders: profileHeaders! },
        parsedFiles.map((rows, i) => {
          const header = perFile[i].statementHeader
          return {
            filename: files[i].filename, source: 'csv', extraction: extractions[i],
            statementHeader: header?.hasDeclaredValues ? StatementHeaderInputSchema.parse(header) : null,
            rows: rows.map(row => ({ ...row, date: row.date.toISOString() })),
          }
        }))
      perFile.forEach((file, i) => {
        file.sourceManifest = manifests[i]
        file.canCheckExisting = extractions[i].extractionVerified && file.rowCount > 0 && file.unreadable === 0
      })
    }

    // F4 "Replace earlier upload" candidates: preview only, no writes. The
    // eligibility mirrors delivery.ts replaceEvidence exactly — flag on,
    // single non-bank CSV (capture already excludes bank-import artifacts,
    // which send no source claim), verified extraction with no unreadable
    // or locked rows, internally consistent declared facts, and a basis the
    // replacement branch would accept. Flag-off and ineligible responses
    // stay byte-identical: nothing here runs, and nothing is attached
    // unless at least one active predecessor matches.
    if (capture && sourceStatementCheckEnabled() && files.length === 1 && files[0].source === 'csv') {
      const extraction = extractions[0]
      const rows = parsedFiles[0] ?? []
      const dates = rows.map((row) => row.date.toISOString().slice(0, 10)).sort()
      const { declaredPeriodStart: start, declaredPeriodEnd: end } = extraction
      const hasLockedRow = !!through && dates.some((date) => date <= through)
      const credits = sum(rows.filter((row) => row.amount > 0).map((row) => row.amount))
      const debits = sum(rows.filter((row) => row.amount < 0).map((row) => row.amount))
      const internalMismatch =
        (extraction.declaredCredits != null && !credits.eq(extraction.declaredCredits)) ||
        (extraction.declaredDebits != null && !debits.abs().eq(money(extraction.declaredDebits).abs())) ||
        (extraction.declaredOpeningBalance != null && extraction.declaredClosingBalance != null &&
          !money(extraction.declaredOpeningBalance).plus(credits).plus(debits).eq(extraction.declaredClosingBalance))
      let basis: 'DECLARED_PERIOD' | 'OBSERVED_SPAN' | null = null
      let from: string | null = null
      let to: string | null = null
      if (start && end) {
        if (dates[0] >= start && dates[dates.length - 1] <= end) {
          basis = 'DECLARED_PERIOD'; from = start; to = end
        }
      } else if (!start && !end && dates.length > 0) {
        basis = 'OBSERVED_SPAN'; from = dates[0]; to = dates[dates.length - 1]
      }
      if (extraction.extractionVerified && extraction.unreadableCount === 0 && rows.length > 0 &&
          extraction.inputCount === rows.length && !hasLockedRow && !internalMismatch && basis && from && to) {
        try {
          const predecessors = await prisma.sourceStatementBatch.findMany({
            where: {
              accountId,
              currency: account.currency,
              supersededBy: null,
              basis,
              ...(basis === 'DECLARED_PERIOD'
                ? { declaredPeriodStart: new Date(`${from}T00:00:00.000Z`), declaredPeriodEnd: new Date(`${to}T00:00:00.000Z`) }
                : { declaredPeriodStart: null, declaredPeriodEnd: null }),
            },
            orderBy: { createdAt: 'desc' },
            select: {
              id: true, createdAt: true, declaredPeriodStart: true, declaredPeriodEnd: true,
              inputCount: true, insertedCount: true, matchedExistingCount: true, sourceOnlyCount: true,
              completeness: true, currency: true,
            },
          })
          // Observed-span predecessors must match the new file's exact row span.
          const spans = basis === 'OBSERVED_SPAN' && predecessors.length
            ? await prisma.sourceStatementLine.groupBy({
                by: ['batchId'],
                where: { accountId, batchId: { in: predecessors.map((batch) => batch.id) } },
                _min: { date: true }, _max: { date: true },
              })
            : []
          const spanByBatch = new Map(spans.map((span) => [span.batchId, span]))
          const candidates = predecessors.flatMap((batch) => {
            let candidateFrom: string
            let candidateTo: string
            if (basis === 'DECLARED_PERIOD') {
              if (!batch.declaredPeriodStart || !batch.declaredPeriodEnd) return []
              candidateFrom = batch.declaredPeriodStart.toISOString().slice(0, 10)
              candidateTo = batch.declaredPeriodEnd.toISOString().slice(0, 10)
            } else {
              const span = spanByBatch.get(batch.id)
              const spanFrom = span?._min.date?.toISOString().slice(0, 10)
              const spanTo = span?._max.date?.toISOString().slice(0, 10)
              if (spanFrom !== from || spanTo !== to) return []
              candidateFrom = spanFrom; candidateTo = spanTo
            }
            return [{
              batchId: batch.id,
              createdAt: batch.createdAt.toISOString(),
              basis,
              from: candidateFrom,
              to: candidateTo,
              inputCount: batch.inputCount,
              insertedCount: batch.insertedCount,
              matchedExistingCount: batch.matchedExistingCount,
              sourceOnlyCount: batch.sourceOnlyCount,
              completeness: batch.completeness,
              currency: batch.currency,
            }]
          })
          if (candidates.length > 0) {
            perFile[0].sourceScope = { basis, from, to, rowCount: rows.length, currency: account.currency }
            perFile[0].replacementCandidates = candidates
          }
        } catch {
          // Preview stays available without replacement offers if candidate lookup fails.
        }
      }
    }
    return ok(preview, {
      businessType,
      projects: projects.filter(project => canAssignProject(businessType, project)),
      totalRows: totalParsed,
      parsedRows: allRows.length,
      ...(scope && { outOfPeriodCount: preview.filter(r => r.date.slice(0, 10) < scope.periodStart || r.date.slice(0, 10) > scope.periodEnd).length }),
      duplicateCount: preview.filter((r) => r.isDuplicate).length,
      skippedCount: totalSkipped,
      skippedAssignmentRuleCount,
      errors: allErrors,
      perFile,
      reconciliations,
    })
  },
})
