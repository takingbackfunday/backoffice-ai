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
    const allCategories = await prisma.category.findMany({ where: { userId } })
    const categoryNameMap = new Map<string, string>(
      allCategories.map((c) => [c.name.toLowerCase(), c.id])
    )

    const preview = planPreview(categorized.map((row, i) => {
      const resolvedCategoryId =
        row.suggestedCategoryId ??
        (row.suggestedCategory ? (categoryNameMap.get(row.suggestedCategory.toLowerCase()) ?? null) : null)
      const resolvedPayeeId = row.suggestedPayeeId ?? null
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
        suggestedCategory: row.suggestedCategory,
        suggestedCategoryId: resolvedCategoryId,
        suggestedProjectId: skippedAssignment ? null : row.suggestedProjectId,
        payeeId: resolvedPayeeId,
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
