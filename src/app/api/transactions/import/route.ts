import { authedRoute } from '@/lib/api-handler'
import { proactiveMonitorsEnabled, requireReviewPilot } from '@/lib/domain/review-pilot'
import { reviewScope } from '@/lib/domain/scope'
import { DomainError, invalid } from '@/lib/domain/errors'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ok, badRequest, notFound, conflict } from '@/lib/api-response'
import { assertAssignmentsAllowed, assignmentSelect, getUserBusinessType } from '@/lib/business-type'
import { assignableProjectIds } from '@/lib/assignments'
import { importHistory } from '@/lib/dedup'
import { loadUserRules } from '@/lib/rules/user-rules'
import { categorizeRows } from '@/lib/rules/categorize-batch'
import { enqueueJob } from '@/lib/background-jobs'
import { headerSignature } from '@/lib/import-signature'
import { logger } from '@/lib/log'
import { verifyRowHashes, scrubForeignRefs, ImportHashMismatchError } from '@/lib/import-rows'
import { acquirePeriodLockGate, lockedThrough, splitLockedRows } from '@/lib/period-locks/guard'
import { StatementHeaderInputSchema, headerSourceFromProfile, persistStatementHeader } from '@/lib/domain/statement-header'
import { withProjectAlias } from '@/lib/project-fields'
import { assertActiveAccount, requireActiveAccount } from '@/lib/accounts'
import { sourceStatementCheckEnabled } from '@/lib/source-statements/flags'
import { SOURCE_STATEMENT_REASON_CODES } from '@/lib/source-statements/policy'
import { refreshPreview, verifyDelivery } from '@/lib/source-statements/manifest'
import { previousDelivery, replaceEvidence, saveEvidence, sourceDecisions, type FileStats } from '@/lib/source-statements/delivery'
import { assertSourceCaptureRole } from '@/lib/source-statements/role'
import { checkCommittedUpload } from '@/lib/source-statements/read-checks'

const nullableString = z.union([z.string(), z.null()]).transform((v) => v ?? '')
const optionalNullableString = z.union([z.string(), z.null()]).transform((v) => (v && v.trim()) ? v.trim() : null).optional()
const MAX_ABS_AMOUNT = 10_000_000_000 // Decimal(12,2) limit

const ImportRowSchema = withProjectAlias(z.object({
  date: z.string().datetime({ offset: true }),
  amount: z.number().finite().refine((n) => Math.abs(n) < MAX_ABS_AMOUNT, { message: 'Amount out of range' }),
  description: nullableString,
  notes: optionalNullableString,
  category: z.string().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  payeeId: z.string().nullable().optional(),
  projectId: z.string().min(1).nullable().optional(),
  suggestedProjectId: z.string().min(1).nullable().optional(),
  matchedRuleId: z.string().nullable().optional(),
  autoSuggested: z.boolean().optional(),
  suggestedPayeeName: z.string().nullable().optional(),
  skip: z.boolean().optional(),
  includeOverlap: z.boolean().optional(),
  existingCount: z.number().int().nonnegative().optional(),
  duplicateHash: z.string(),
  occurrence: z.number().int().min(0).optional(),
  rawData: z.record(nullableString),
}), 'canonical')

const ImportSourceSchema = z.enum(['csv', 'pdf', 'excel'])

const ImportFileSchema = withProjectAlias(z.object({
  filename: z.string().min(1),
  defaultProjectId: z.string().min(1).nullish(),
  rows: z.array(ImportRowSchema),
  // Stage C C2: statement-header draft from the /api/upload preview
  // (processCSV). Persisted against the ImportBatch only when the coverage
  // flag is on; without a complete period nothing is stored (unknown).
  statementHeader: StatementHeaderInputSchema.nullable().optional(),
  // Matching columns can come from different formats in one upload.
  source: ImportSourceSchema.optional(),
  sourceManifest: z.string().min(1).max(512_000).optional(),
}), 'canonical')

const ProfileSchema = z.object({
  headers: z.array(z.string()),
  mapping: z.record(z.string()),
  source: ImportSourceSchema.default('csv'),
})

const ImportBodySchema = withProjectAlias(z.object({
  reviewId: z.string().min(1).optional(),
  accountId: z.string().min(1),
  files: z.array(ImportFileSchema).min(1).optional(),
  filename: z.string().min(1).optional(),
  defaultProjectId: z.string().min(1).nullish(),
  rows: z.array(ImportRowSchema).optional(),
  profile: ProfileSchema.optional(),
  sourceAction: z.enum(['capture', 'check_existing']).optional(),
  replacement: z.object({
    supersedesBatchId: z.string().min(1),
    reasonCode: z.enum(SOURCE_STATEMENT_REASON_CODES),
  }).strict().optional(),
}).refine(
  (d) => d.files || (d.filename && d.rows),
  { message: 'Either files or filename+rows is required' }
).refine(
  d => !d.files || d.defaultProjectId === undefined,
  { message: 'When using files, specify defaults on each file.' },
), 'canonical')

export const POST = authedRoute<void, z.infer<typeof ImportBodySchema>>({
  bodySchema: ImportBodySchema,
  handler: async ({ userId, body }) => {
  try {
    const { accountId, profile, reviewId, replacement } = body
    if (reviewId) requireReviewPilot()
    const files = body.files ?? [{ filename: body.filename!, rows: body.rows!, defaultProjectId: body.defaultProjectId }]
    const checkExisting = body.sourceAction === 'check_existing'
    const capture = !!(body.sourceAction || replacement || files.some(f => f.sourceManifest !== undefined))
    if (capture && (!sourceStatementCheckEnabled() || !body.files || !profile || profile.source !== 'csv' ||
        body.rows || body.filename || files.length > 50 || files.some(f => !f.sourceManifest || f.source !== 'csv') ||
        (replacement && (files.length !== 1 || body.sourceAction)))) throw refreshPreview()

    const account = await prisma.account.findFirst({ where: { id: accountId, userId } })
    if (!account) return notFound('Account not found or does not belong to you')
    // Fail fast for a stale preview target; the locked recheck in the commit
    // transaction below is authoritative if the account is archived meanwhile.
    assertActiveAccount(account)

    // Server is the authority: hashes must match the row data
    try {
      for (const f of files) verifyRowHashes(accountId, f.rows)
    } catch (err) {
      if (err instanceof ImportHashMismatchError) return badRequest(err.message)
      throw err
    }

    // Only allow links to this user's own categories/payees
    const refCategoryIds = [...new Set(files.flatMap((f) => f.rows.map((r) => r.categoryId).filter((v): v is string => !!v)))]
    const refPayeeIds = [...new Set(files.flatMap((f) => f.rows.map((r) => r.payeeId).filter((v): v is string => !!v)))]
    const [ownedCats, ownedPayees] = await Promise.all([
      refCategoryIds.length ? prisma.category.findMany({ where: { userId, id: { in: refCategoryIds } }, select: { id: true } }) : [],
      refPayeeIds.length ? prisma.payee.findMany({ where: { userId, id: { in: refPayeeIds } }, select: { id: true } }) : [],
    ])
    const owned = { categoryIds: new Set(ownedCats.map((c) => c.id)), payeeIds: new Set(ownedPayees.map((p) => p.id)) }
    let scrubbedTotal = 0
    const cleanFiles = files.map((f) => {
      const { rows, scrubbed } = scrubForeignRefs(f.rows, owned)
      scrubbedTotal += scrubbed
      return { ...f, rows }
    })
    if (scrubbedTotal > 0) logger.warn('import', 'dropped foreign category/payee refs', { userId, scrubbedTotal })

    const { totalImported, totalSkipped, batchIds, allImportedIds, lockedRows, overlapAmbiguous, skippedAssignmentRuleCount, perFile, replayed } = await prisma.$transaction(
      async (tx) => {
        await acquirePeriodLockGate(tx, userId, false)
        // Single account lock (period gate first): rechecks ownership and
        // rejects an account archived after the preview was opened.
        const current = await requireActiveAccount(tx, userId, accountId)
        const scope = reviewId ? (await reviewScope(tx, userId, reviewId)).scope : null
        if (scope && !scope.accountIds.includes(accountId)) {
          throw invalid('Choose an account in this review.')
        }
        const delivery = capture && profile
          ? verifyDelivery({ userId, accountId, currency: current.currency, scope, mapping: profile.mapping,
            profileHeaders: profile.headers }, files, body)
          : null
        if (delivery) {
          try {
            await assertSourceCaptureRole(tx)
          } catch {
            throw new DomainError('Statement capture is unavailable. No changes were made.', 503, 'CAPTURE_UNAVAILABLE')
          }
          const receipt = await previousDelivery(tx, delivery, files)
          if (receipt) return receipt
          if (checkExisting && delivery.files.some(f => !f.extraction.extractionVerified ||
              !f.extraction.inputCount || f.extraction.unreadableCount !== 0)) throw refreshPreview()
        }
        const through = await lockedThrough(tx, userId)
        const allRows = cleanFiles.flatMap(file => file.rows)
        const history = await importHistory(tx, accountId, allRows)
        if (replacement) {
          if (!delivery) throw refreshPreview()
          return replaceEvidence(tx, delivery, replacement, cleanFiles[0], through, history.reconcile(allRows))
        }
        const rules = await loadUserRules(userId, tx)
        const businessType = await getUserBusinessType(userId, tx)
        const allowedProjectIds = assignableProjectIds(businessType, await tx.project.findMany({
          where: { userId }, select: assignmentSelect,
        }))
        const lockedRows = splitLockedRows(allRows, through, row => new Date(row.date)).lockedRows
        // Only opted-in preview auto-suggestions are checked for drift; use the
        // same owner category-name lookup as /api/upload preview.
        const hasAutoSuggested = allRows.some(row => row.autoSuggested)
        const categoryIdByLowerName = new Map<string, string>((hasAutoSuggested
          ? await tx.category.findMany({ where: { userId }, select: { id: true, name: true } }) : []
        ).map(category => [category.name.toLowerCase(), category.id]))
        const payeeNames = new Map((allRows.some(row => row.autoSuggested && row.suggestedPayeeName != null)
          ? await tx.payee.findMany({ where: { userId, id: { in: refPayeeIds } }, select: { id: true, name: true } }) : []
        ).map(payee => [payee.id, payee.name]))
        let totalImported = 0
        let totalSkipped = 0
        let overlapAmbiguous = 0
        let skippedAssignmentRuleCount = 0
        const batchIds: string[] = []
        const allImportedIds: string[] = []
        const perFile: FileStats[] = []

        for (const [fileIndex, file] of cleanFiles.entries()) {
          const previousOverlaps = overlapAmbiguous
          const previousSkippedRules = skippedAssignmentRuleCount
          const { unlocked } = splitLockedRows(file.rows, through, row => new Date(row.date))
          const candidates = history.reconcile(unlocked)
          const stats: FileStats = { filename: file.filename, imported: 0, duplicates: candidates.filter(r => r.isDuplicate).length,
            excluded: 0, locked: file.rows.length - unlocked.length }
          perFile.push(stats)
          const fresh = candidates.filter((row, index) => {
            if (row.isDuplicate) return false
            const previewCount = unlocked[index].existingCount
            if (previewCount !== undefined && previewCount !== row.existingCount && !row.skip) throw new ImportHashMismatchError()
            if (row.overlapWarning) {
              overlapAmbiguous++
              if (!row.skip && row.includeOverlap === undefined) throw new ImportHashMismatchError()
              return !row.skip && row.includeOverlap
            }
            return !row.skip
          })
          const validated = categorizeRows(fresh.map(row => ({
            ...row, accountName: current.name, currency: current.currency,
          })), rules)
          stats.excluded = unlocked.length - stats.duplicates - fresh.length
          const newRows = history.allocate(fresh.map((row, i) => {
            const suggestion = validated[i]
            const suggestedProjectId = suggestion.suggestedProjectId && allowedProjectIds.has(suggestion.suggestedProjectId)
              ? suggestion.suggestedProjectId : null
            if (suggestion.suggestedProjectId && !suggestedProjectId) skippedAssignmentRuleCount++
            if (row.projectId === undefined && (
              (row.suggestedProjectId !== undefined && row.suggestedProjectId !== suggestedProjectId) ||
              (row.matchedRuleId !== undefined && row.matchedRuleId !== suggestion.matchedRuleId)
            )) throw new ImportHashMismatchError()
            // Auto-suggested values the user reviewed must still match current
            // recategorization; on drift require a fresh preview rather than
            // assigning unreviewed Payee/category. Explicit choices are untouched.
            if (row.autoSuggested) {
              const currentCategory = suggestion.suggestedCategory || null
              const currentCategoryId = suggestion.suggestedCategoryId ??
                (currentCategory ? categoryIdByLowerName.get(currentCategory.toLowerCase()) ?? null : null)
              if ((row.category || null) !== currentCategory ||
                  (row.categoryId ?? null) !== currentCategoryId ||
                  (row.payeeId ?? null) !== (suggestion.suggestedPayeeId ?? null) ||
                  (row.suggestedPayeeName != null && (!row.payeeId || row.suggestedPayeeName !== payeeNames.get(row.payeeId)))) {
                throw new ImportHashMismatchError()
              }
            }
            // Payee-only rules can carry an empty categoryName; never persist ''.
            return {
              ...row, category: row.category || null,
              projectId: row.projectId !== undefined ? row.projectId : suggestedProjectId ?? file.defaultProjectId ?? null,
            }
          }))
          await assertAssignmentsAllowed(userId, [...new Set(newRows.flatMap(row => row.projectId ? [row.projectId] : []))], tx)
          const captureFile = async (importBatchId: string | null) => {
            if (!delivery) return
            const decisions = sourceDecisions(file.rows, through, candidates, newRows, checkExisting)
            stats.sourceBatchId = await saveEvidence(tx, delivery, fileIndex, decisions, importBatchId,
              overlapAmbiguous - previousOverlaps, skippedAssignmentRuleCount - previousSkippedRules)
          }
          if (newRows.length === 0) {
            await captureFile(null)
            totalSkipped += unlocked.length
            continue
          }
          if (checkExisting) throw refreshPreview()

          const importBatch = await tx.importBatch.create({
            data: { accountId, filename: file.filename, rowCount: 0, skippedCount: 0 },
          })

          const { count } = await tx.transaction.createMany({
            data: newRows.map((row) => ({
              accountId,
              importBatchId: importBatch.id,
              importOverlap: row.overlapWarning,
              date: new Date(row.date),
              amount: row.amount,
              description: row.description,
              notes: row.notes ?? null,
              category: row.category ?? null,
              categoryId: row.categoryId ?? null,
              payeeId: row.payeeId ?? null,
              projectId: row.projectId,
              duplicateHash: row.duplicateHash,
              rawData: row.rawData,
              tags: [],
            })),
            skipDuplicates: true,
          })
          stats.imported = count
          if (delivery && count !== newRows.length) throw refreshPreview()
          stats.duplicates += newRows.length - count

          if (count === 0) {
            await tx.importBatch.delete({ where: { id: importBatch.id } })
            totalSkipped += unlocked.length
            continue
          }

          await tx.importBatch.update({
            where: { id: importBatch.id },
            data: { rowCount: count, skippedCount: unlocked.length - count },
          })

          // Stage C C2: persist statement-header evidence atomically with the
          // batch. No-op when the flag is off or nothing was declared.
          await persistStatementHeader(tx, {
            importBatchId: importBatch.id,
            accountId,
            currency: current.currency,
            source: headerSourceFromProfile(file.source ?? profile?.source),
            draft: file.statementHeader ?? null,
          })

          const importedTxs = await tx.transaction.findMany({
            where: { importBatchId: importBatch.id },
            select: { id: true, duplicateHash: true, date: true, description: true, amount: true },
          })
          importedTxs.forEach(history.remember)
          await captureFile(importBatch.id)
          allImportedIds.push(...importedTxs.map((t) => t.id))
          totalImported += count
          totalSkipped += unlocked.length - count
          batchIds.push(importBatch.id)
        }

        if (totalImported > 0) {
          await tx.account.update({ where: { id: accountId }, data: { lastImportAt: new Date() } })
          if (reviewId) {
            const { attachImport } = await import('@/lib/domain/review-service')
            for (const batchId of batchIds) await attachImport(tx, userId, reviewId, batchId)
          }
        }

        return { totalImported, totalSkipped, batchIds, allImportedIds, lockedRows, overlapAmbiguous, skippedAssignmentRuleCount, perFile, replayed: false }
      },
      { maxWait: 10_000, timeout: 60_000 }
    )

    // Best-effort profile upsert — never fail the import. Runs in its own
    // transaction under the account lock so a profile cannot be retargeted
    // to an account archived after the commit; if that check fails the
    // saved default is simply left unchanged.
    if (profile && !replayed && !replacement && (!capture || totalImported > 0)) {
      try {
        const signature = headerSignature(profile.headers)
        await prisma.$transaction(async (tx) => {
          await requireActiveAccount(tx, userId, accountId)
          await tx.importProfile.upsert({
            where: { userId_signature: { userId, signature } },
            create: {
              userId,
              signature,
              headers: profile.headers,
              mapping: profile.mapping,
              accountId,
              source: profile.source,
              useCount: 1,
            },
            update: {
              headers: profile.headers,
              mapping: profile.mapping,
              accountId,
              source: profile.source,
              useCount: { increment: 1 },
              lastUsedAt: new Date(),
            },
          })
        })
      } catch (err) {
        // Archiving between commit and this best-effort write is expected:
        // skip quietly instead of reporting a non-critical failure as an error.
        if (err instanceof DomainError && err.code === 'ACCOUNT_ARCHIVED') {
          logger.warn('import', 'profile not saved for archived account (non-critical)', { userId })
        } else {
          logger.error('import', 'profile upsert failed (non-critical)', { userId })
        }
      }
    }

    // Enqueue jobs created by this import so the completion dialog can poll only these.
    // C1: one proactive-monitor job per new batch (HA-P5 — evaluated on next
    // upload). Flag-gated; enqueue failures never fail the import.
    const jobIds: string[] = []
    if (allImportedIds.length > 0) {
      const results = await Promise.allSettled([
        enqueueJob('invoice-matching', userId, { userId, importedIds: allImportedIds }),
        enqueueJob('receipt-matching', userId, { userId, importedIds: allImportedIds }),
        enqueueJob('rules-agent', userId, { userId }),
        ...(proactiveMonitorsEnabled() && batchIds.length
          ? batchIds.map(importBatchId => enqueueJob('proactive-monitor', userId, { userId, importBatchId }))
          : []),
      ])
      for (const result of results) {
        if (result.status === 'fulfilled') jobIds.push(result.value)
        else logger.error('import', 'failed to enqueue job', { userId })
      }
    }

    const bankChecks = await checkCommittedUpload(prisma, userId, accountId, perFile)
    return ok({
      ...(bankChecks && { bankChecks }),
      imported: totalImported,
      skipped: totalSkipped,
      overlapAmbiguous,
      skippedAssignmentRuleCount,
      perFile,
      duplicates: perFile.reduce((n, file) => n + file.duplicates, 0),
      excluded: perFile.reduce((n, file) => n + file.excluded, 0),
      batchIds,
      jobIds,
      lockedRows,
    })
  } catch (err) {
    if (err instanceof ImportHashMismatchError) return conflict(err.message)
    throw err
  }
  },
})
