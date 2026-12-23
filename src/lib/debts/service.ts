/**
 * Debt payment-split service (Checkpoint C): payment-rule CRUD and the
 * statement-driven preview. The preview matches outflows by the rule's
 * account/payee/description matchers against editable, unsplit transactions
 * and runs the pure core from `payment-splits.ts` over the debt's lender
 * balance anchors — it never invents a balance, and a matched payment whose
 * memo mentions a lease refuses the whole preview (leases are not debt).
 */
import type { Debt, DebtPaymentRule, Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { editableTransactionWhere } from '@/lib/mcp/finance-scope'
import { centsFromDecimal, type Cents } from '@/lib/tax-close/types'
import {
  previewDebtPaymentSplits,
  rateMilliPctFromPct,
  DebtPaymentSplitError,
  type DebtPaymentSplitPreview,
  type FixedPaymentSplitInput,
} from './payment-splits'
import { DebtSplitError, debtNotFound, DEBT_SPLIT_MAX_ROWS } from './policy'
import { debtEscrowEnabled } from './escrow-config'
import { ownedProjectIdSet } from '@/lib/owned-projects'
import { lockOwnedAccounts } from '@/lib/accounts'
import { DomainError } from '@/lib/domain/errors'

export type EscrowModeInput = 'NONE' | 'FIXED_MONTHLY' | 'PER_PAYMENT_OVERRIDE'

export type DebtPaymentRuleInput = {
  matchAccountId?: string | null
  matchPayeeId?: string | null
  matchDescription?: string | null
  scheduledPaymentCents: Cents
  principalCategoryId: string
  interestCategoryId: string
  workspaceId?: string | null
  isActive?: boolean
  /** PITI escrow (R3); omitted keeps the stored mode on update-by-replace = NONE unless supplied. */
  escrowMode?: EscrowModeInput
  scheduledEscrowCents?: Cents | null
  escrowCategoryId?: string | null
}

type Db = Prisma.TransactionClient

export function serializePaymentRule(rule: DebtPaymentRule, ownedProjectIds: ReadonlySet<string>) {
  return {
    id: rule.id,
    debtId: rule.debtId,
    matchAccountId: rule.matchAccountId,
    matchPayeeId: rule.matchPayeeId,
    matchDescription: rule.matchDescription,
    scheduledPayment: rule.scheduledPayment.toFixed(2),
    principalCategoryId: rule.principalCategoryId,
    interestCategoryId: rule.interestCategoryId,
    escrowMode: rule.escrowMode,
    scheduledEscrow: rule.scheduledEscrow === null ? null : rule.scheduledEscrow.toFixed(2),
    scheduledEscrowCents: rule.scheduledEscrow === null ? null : centsFromDecimal(rule.scheduledEscrow),
    escrowCategoryId: rule.escrowCategoryId,
    workspaceId: rule.projectId !== null && ownedProjectIds.has(rule.projectId) ? rule.projectId : null,
    isActive: rule.isActive,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  }
}

async function requireOwnedDebt(db: Db, userId: string, debtId: string): Promise<Debt> {
  const debt = await db.debt.findFirst({ where: { id: debtId, userId } })
  if (!debt) throw debtNotFound()
  return debt
}

const leaseLike = (value: string | null | undefined) => /\blease\b/i.test(value ?? '')

/** Create or replace the payment rule for one owned debt. */
export async function upsertPaymentRule(userId: string, debtId: string, input: DebtPaymentRuleInput) {
  // One transaction: the match-account row lock is held until the rule lands,
  // so a concurrent account delete either commits first (lock throws, mapped
  // to the same debtNotFound() below) or recounts this rule as a blocker.
  return prisma.$transaction(async tx => {
    const debt = await requireOwnedDebt(tx, userId, debtId)
    if (leaseLike(debt.creditor) || leaseLike(debt.collateral)) {
      throw new DebtSplitError(409, 'This looks like a lease, not debt. Leases are excluded from debt payment splits.')
    }
    const matchDescription = input.matchDescription?.trim() ? input.matchDescription.trim() : null
    if (!input.matchAccountId && !input.matchPayeeId && !matchDescription) {
      throw new DebtSplitError(400, 'Provide at least one matcher: account, payee, or description.')
    }
    // PITI escrow config (R3): mode ≠ NONE requires an owned escrow category;
    // FIXED_MONTHLY additionally requires a positive scheduled escrow. The
    // category's statement role is deliberately not enforced here (mirroring
    // principal/interest) — statements surface a mis-tagged category in the
    // escrow attribution bucket instead.
    const escrowMode: EscrowModeInput = input.escrowMode ?? 'NONE'
    if (escrowMode !== 'NONE' && escrowMode !== 'FIXED_MONTHLY' && escrowMode !== 'PER_PAYMENT_OVERRIDE') {
      throw new DebtSplitError(400, 'Escrow mode must be NONE, FIXED_MONTHLY or PER_PAYMENT_OVERRIDE.')
    }
    if (escrowMode !== 'NONE' && !input.escrowCategoryId) {
      throw new DebtSplitError(400, 'Choose an escrow category for escrowed payment splits.')
    }
    if (input.scheduledEscrowCents !== null && input.scheduledEscrowCents !== undefined && input.scheduledEscrowCents < 0) {
      throw new DebtSplitError(400, 'Scheduled escrow must be zero or positive.')
    }
    if (escrowMode === 'FIXED_MONTHLY' && !(input.scheduledEscrowCents && input.scheduledEscrowCents > 0)) {
      throw new DebtSplitError(400, 'A fixed monthly escrow requires a positive scheduled escrow amount.')
    }
    // matchAccountId is a loose column (no FK): lock + ownership-check it here
    // instead of a findFirst, in the same transaction as the upsert.
    let account: { id: string } | null = null
    if (input.matchAccountId) {
      try {
        await lockOwnedAccounts(tx, userId, [input.matchAccountId])
        account = { id: input.matchAccountId }
      } catch (error) {
        if (!(error instanceof DomainError)) throw error
      }
    }
    const [payee, principalCategory, interestCategory, escrowCategory, project] = await Promise.all([
      input.matchPayeeId
        ? tx.payee.findFirst({ where: { id: input.matchPayeeId, userId }, select: { id: true } })
        : null,
      tx.category.findFirst({ where: { id: input.principalCategoryId, userId }, select: { id: true } }),
      tx.category.findFirst({ where: { id: input.interestCategoryId, userId }, select: { id: true } }),
      input.escrowCategoryId
        ? tx.category.findFirst({ where: { id: input.escrowCategoryId, userId }, select: { id: true } })
        : null,
      input.workspaceId
        ? tx.project.findFirst({ where: { id: input.workspaceId, userId }, select: { id: true } })
        : null,
    ])
    if (
      (input.matchAccountId && !account) ||
      (input.matchPayeeId && !payee) ||
      !principalCategory ||
      !interestCategory ||
      (input.escrowCategoryId && !escrowCategory) ||
      (input.workspaceId && !project)
    ) {
      throw debtNotFound()
    }
    const data = {
      userId,
      matchAccountId: input.matchAccountId ?? null,
      matchPayeeId: input.matchPayeeId ?? null,
      matchDescription,
      scheduledPayment: (input.scheduledPaymentCents / 100).toFixed(2),
      principalCategoryId: input.principalCategoryId,
      interestCategoryId: input.interestCategoryId,
      escrowMode,
      scheduledEscrow: input.scheduledEscrowCents === null || input.scheduledEscrowCents === undefined
        ? null
        : (input.scheduledEscrowCents / 100).toFixed(2),
      escrowCategoryId: input.escrowCategoryId ?? null,
      ...(input.workspaceId !== undefined ? { projectId: input.workspaceId } : {}),
      isActive: input.isActive ?? true,
    }
    const rule = await tx.debtPaymentRule.upsert({
      where: { debtId },
      create: { debtId, ...data },
      update: data,
    })
    return serializePaymentRule(rule, await ownedProjectIdSet(tx, userId, [rule.projectId]))
  })
}

export async function getPaymentRule(userId: string, debtId: string) {
  await requireOwnedDebt(prisma, userId, debtId)
  const rule = await prisma.debtPaymentRule.findFirst({ where: { debtId, userId } })
  return rule ? serializePaymentRule(rule, await ownedProjectIdSet(prisma, userId, [rule.projectId])) : null
}

export async function deletePaymentRule(userId: string, debtId: string) {
  await requireOwnedDebt(prisma, userId, debtId)
  await prisma.debtPaymentRule.deleteMany({ where: { debtId, userId } })
  return { deleted: true }
}

const matchedSelect = {
  id: true,
  date: true,
  amount: true,
  description: true,
  accountId: true,
  splitRevision: true,
  updatedAt: true,
  account: { select: { name: true, currency: true } },
} satisfies Prisma.TransactionSelect

export type MatchedPaymentRow = Prisma.TransactionGetPayload<{ select: typeof matchedSelect }>

export type DebtPreviewContext = {
  debt: Debt
  rule: DebtPaymentRule
  preview: DebtPaymentSplitPreview
  excessAsPrincipal: boolean
  /** Normalized owner-entered fixed splits, when the preview ran in FIXED mode. */
  fixedSplits?: FixedPaymentSplitInput[]
  /** PITI escrow carve-out actually applied, when the flag + rule mode enabled it. */
  escrow?: { mode: EscrowModeInput; scheduledEscrowCents: Cents; overridesByTransactionId?: Record<string, Cents> }
}

function interest1098ForYear(debt: Debt, taxYear: number): Cents | null {
  const entries = debt.interest1098
  if (!Array.isArray(entries)) return null
  for (const entry of entries) {
    if (entry && typeof entry === 'object') {
      const record = entry as Record<string, unknown>
      if (record.taxYear === taxYear && typeof record.interestCents === 'number' && Number.isSafeInteger(record.interestCents)) {
        return record.interestCents
      }
    }
  }
  return null
}

/** Match eligible (editable, unsplit, outflow) payments for a rule; lease memos and overflow refuse. */
async function matchPayments(db: Db, userId: string, rule: DebtPaymentRule): Promise<MatchedPaymentRow[]> {
  const matched = await db.transaction.findMany({
    where: {
      amount: { lt: 0 },
      account: { userId },
      AND: [editableTransactionWhere(userId), { splits: { none: {} } }],
      ...(rule.matchAccountId ? { accountId: rule.matchAccountId } : {}),
      ...(rule.matchPayeeId ? { payeeId: rule.matchPayeeId } : {}),
      ...(rule.matchDescription
        ? { description: { contains: rule.matchDescription, mode: 'insensitive' as const } }
        : {}),
    },
    select: matchedSelect,
    orderBy: [{ date: 'asc' }, { id: 'asc' }],
  })

  if (matched.some((tx) => leaseLike(tx.description))) {
    throw new DebtSplitError(
      409,
      'A matched payment mentions a lease. Leases are not debt — refine the rule matchers or the payment memo.',
    )
  }
  if (matched.length > DEBT_SPLIT_MAX_ROWS) {
    throw new DebtSplitError(400, `Too many matched payments (${matched.length}). Refine the rule matchers to a single anchor window.`)
  }
  return matched
}

/** Matched payments for one owned debt's rule, without running the preview (fixed-split entry UI). */
export async function listMatchedDebtPayments(db: Db, userId: string, debtId: string) {
  const debt = await requireOwnedDebt(db, userId, debtId)
  const rule = await db.debtPaymentRule.findFirst({ where: { debtId, userId } })
  if (!rule) throw new DebtSplitError(409, 'This debt has no payment rule. Create one before previewing splits.')
  if (!rule.isActive) throw new DebtSplitError(409, 'This debt payment rule is inactive.')
  const matched = await matchPayments(db, userId, rule)
  return { debt, rule, matched }
}

/**
 * Load the debt + rule + anchors, match eligible payments, and run the pure
 * preview. Callable inside a caller transaction (batch propose/resolve).
 * When `fixedSplits` are supplied the preview runs in owner-entered FIXED
 * mode (anchors and interest rate are not consulted); otherwise it runs
 * anchored from the debt's lender balance anchors.
 */
export async function previewForDebt(
  db: Db,
  userId: string,
  debtId: string,
  options: {
    excessAsPrincipal?: boolean
    fixedSplits?: readonly FixedPaymentSplitInput[]
    perPaymentEscrowOverrides?: Record<string, Cents>
  } = {},
): Promise<DebtPreviewContext & { matched: MatchedPaymentRow[] }> {
  const debt = await requireOwnedDebt(db, userId, debtId)
  const rule = await db.debtPaymentRule.findFirst({ where: { debtId, userId } })
  if (!rule) throw new DebtSplitError(409, 'This debt has no payment rule. Create one before previewing splits.')
  if (!rule.isActive) throw new DebtSplitError(409, 'This debt payment rule is inactive.')
  const fixedSplits = options.fixedSplits && options.fixedSplits.length > 0 ? options.fixedSplits : undefined
  if (!fixedSplits && debt.interestRatePct === null) {
    throw new DebtSplitError(409, 'This debt has no interest rate. Set interestRatePct before previewing splits.')
  }
  const excessAsPrincipal = options.excessAsPrincipal ?? true

  const anchors = fixedSplits
    ? []
    : await db.debtBalance.findMany({
        where: { debtId },
        orderBy: [{ date: 'asc' }],
        select: { date: true, balance: true },
      })

  const matched = await matchPayments(db, userId, rule)

  // PITI carve-out applies only when DEBT_ESCROW_ENABLED is on and the rule
  // configures escrow; the scheduled payment on the rule is then the total
  // PITI outflow. FIXED-mode escrow portions still validate against the
  // engine even with the flag off (they refuse — fail-closed).
  const escrow = debtEscrowEnabled() && rule.escrowMode !== 'NONE'
    ? {
        mode: rule.escrowMode as EscrowModeInput,
        scheduledEscrowCents: rule.scheduledEscrow === null ? 0 : centsFromDecimal(rule.scheduledEscrow),
        ...(options.perPaymentEscrowOverrides ? { overridesByTransactionId: options.perPaymentEscrowOverrides } : {}),
      }
    : undefined

  let preview: DebtPaymentSplitPreview
  try {
    preview = previewDebtPaymentSplits({
      scheduledPaymentCents: centsFromDecimal(rule.scheduledPayment),
      rateMilliPct: debt.interestRatePct === null ? 0 : rateMilliPctFromPct(debt.interestRatePct.toString()),
      anchors: anchors.map((anchor) => ({
        date: anchor.date.toISOString().slice(0, 10),
        balanceCents: centsFromDecimal(anchor.balance),
      })),
      fixedSplits,
      payments: matched.map((tx) => ({
        transactionId: tx.id,
        date: tx.date.toISOString().slice(0, 10),
        amountCents: centsFromDecimal(tx.amount),
      })),
      interest1098Cents: matched.length
        ? interest1098ForYear(debt, Number(matched[matched.length - 1].date.toISOString().slice(0, 4)))
        : null,
      excessAsPrincipal,
      escrow,
    })
  } catch (error) {
    if (error instanceof DebtPaymentSplitError) throw new DebtSplitError(409, error.message)
    throw error
  }

  return {
    debt, rule, preview, matched, excessAsPrincipal,
    ...(escrow ? { escrow } : {}),
    ...(fixedSplits ? { fixedSplits: fixedSplits.map((f) => ({
      transactionId: f.transactionId,
      principalCents: f.principalCents,
      interestCents: f.interestCents,
      escrowCents: f.escrowCents ?? 0,
    })) } : {}),
  }
}
