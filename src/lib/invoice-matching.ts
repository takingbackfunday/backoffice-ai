/**
 * Post-import invoice payment suggestion matching.
 *
 * After new transactions are imported/created, scan for positive transactions
 * on CLIENT or PROPERTY projects and create InvoicePaymentSuggestion rows
 * for open invoices. Matching is ALWAYS suggestion-only: nothing in this
 * module creates InvoicePayment rows or changes Invoice.status. A human must
 * review and accept each suggestion.
 *
 * Matching rules:
 *   1. Transaction must be positive and tagged to a CLIENT or PROPERTY project
 *   2. Not already linked to an InvoicePayment
 *   3. No existing PENDING suggestion for this transaction/invoice
 *   4. Invoice currency must match the account currency
 *   5. Find open invoices (SENT/PARTIAL/OVERDUE/DRAFT) for the project
 *      - CLIENT: invoices via clientProfile
 *      - PROPERTY: invoices via leases on this property OR applicants on this property
 *   6. Compute each invoice's outstanding balance (total - paid, excluding
 *      forgiven lines and voided payments)
 *   7. HIGH confidence = exact amount match against exactly one open invoice,
 *      or invoice number appears in the transaction description/notes
 *   8. MEDIUM confidence = one suggestion per open invoice so the user chooses
 *   9. Memos mentioning "deposit" are flagged as conflicting evidence
 */

import Decimal from 'decimal.js'
import { prisma } from '@/lib/prisma'
import { money, computeInvoiceTotals, fmtMoney } from '@/lib/money'
import type { Prisma } from '@/generated/prisma/client'

export const matchableCredit = (userId: string, projectId?: string): Prisma.TransactionWhereInput => ({
  account: { userId }, amount: { gt: 0 }, invoicePayment: null, securityDepositEvent: null, bill: null, splits: { none: {} },
  workspace: { id: projectId, userId, type: { in: ['CLIENT', 'PROPERTY'] }, accountingRole: 'STANDARD', isActive: true },
})

export const invoiceOnProject = (userId: string, projectId: string): Prisma.InvoiceWhereInput => ({
  OR: [
    { clientProfile: { workspace: { userId, id: projectId } } },
    { lease: { tenant: { userId }, unit: { propertyProfile: { workspace: { userId, id: projectId } } } } },
    { applicant: { propertyProfile: { workspace: { userId, id: projectId } } } },
  ],
})

/** Pending suggestions are historical hints; never present one as actionable
 * after its bank row moved to a different project or the balance changed. */
export async function liveSuggestions(db: Prisma.TransactionClient, userId: string, filter: {
  invoiceId?: string; projectId?: string; leaseId?: string; clientsOnly?: boolean; id?: string
} = {}) {
  const pending = await db.invoicePaymentSuggestion.findMany({
    where: { userId, id: filter.id, invoiceId: filter.invoiceId, status: 'PENDING',
      transaction: matchableCredit(userId, filter.projectId),
      invoice: { leaseId: filter.leaseId, status: { notIn: ['VOID', 'PAID'] },
        ...(filter.clientsOnly && { clientProfile: { workspace: { userId } } }) } },
    include: {
      transaction: { select: { id: true, description: true, date: true, amount: true, workspaceId: true,
        account: { select: { currency: true } } } },
      invoice: { select: { id: true, invoiceNumber: true, currency: true, lineItems: true, payments: true,
        clientProfile: { select: { workspaceId: true } },
        lease: { select: { tenant: { select: { userId: true } }, unit: { select: { propertyProfile: { select: { workspaceId: true } } } } } },
        applicant: { select: { propertyProfile: { select: { workspaceId: true } } } } } },
    }, orderBy: { createdAt: 'desc' },
  })
  return pending.flatMap(({ transaction, invoice, ...hint }) => {
    const projectId = invoice.clientProfile?.workspaceId ?? invoice.lease?.unit.propertyProfile.workspaceId ??
      invoice.applicant?.propertyProfile.workspaceId
    if (!projectId || projectId !== transaction.workspaceId || (invoice.lease && invoice.lease.tenant.userId !== userId) ||
      invoice.currency !== transaction.account.currency || transaction.amount.gt(computeInvoiceTotals(invoice).balance)) return []
    const { id, description, date, amount } = transaction
    return [{ ...hint, transaction: { id, description, date, amount }, invoice: { id: invoice.id, invoiceNumber: invoice.invoiceNumber } }]
  })
}

export type OpenInvoice = {
  id: string
  invoiceNumber: string
  status: string
  currency: string
  lineItems: { quantity: Decimal.Value; unitPrice: Decimal.Value; forgivenAt?: Date | null }[]
  payments: { amount: Decimal.Value; voidedAt?: Date | null }[]
}

export type Suggestion = {
  userId: string
  transactionId: string
  invoiceId: string
  confidence: 'high' | 'medium'
  reasoning: string
}

const DEPOSIT_CONFLICT_RE = /deposit/i

function depositConflictNote(description: string | null, notes: string | null): string {
  const memo = `${description ?? ''} ${notes ?? ''}`
  if (!DEPOSIT_CONFLICT_RE.test(memo)) return ''
  return ' Memo mentions "deposit" — confirm this credit is not a security deposit before recording a payment.'
}

/**
 * Pure matching logic — no Prisma I/O. Given a transaction and open invoices,
 * compute suggestions for payment application. Always returns suggestions
 * (never signals auto-apply).
 */
export function matchTransactionToInvoices(opts: {
  txId: string
  txAmount: Decimal.Value
  txCurrency: string
  txDescription: string | null
  txNotes: string | null
  openInvoices: OpenInvoice[]
  alreadySuggestedIds: Set<string>
  userId: string
}): Suggestion[] {
  const { txId, txAmount, txCurrency, txDescription, txNotes, openInvoices, alreadySuggestedIds, userId } = opts
  const txAmountDec = money(txAmount)
  const suggestions: Suggestion[] = []

  if (openInvoices.length === 0) return suggestions

  const txDesc = `${txDescription ?? ''} ${txNotes ?? ''}`.toLowerCase()
  const conflictNote = depositConflictNote(txDescription, txNotes)

  // Only invoices in the same currency as the transaction's account are eligible.
  const currencyMatched = openInvoices.filter(inv => inv.currency === txCurrency)

  const invoicesWithBalance = currencyMatched
    .map(inv => {
      const { total, paid } = computeInvoiceTotals(inv)
      const balance = total.minus(paid)
      return { inv, total, paid, balance }
    })
    .filter(({ balance }) => balance.gt(0))

  if (invoicesWithBalance.length === 0) return suggestions

  // Check for invoice number reference in transaction text (high confidence signal)
  const invoiceNumberMatch = invoicesWithBalance.find(({ inv }) =>
    inv.invoiceNumber && txDesc.includes(inv.invoiceNumber.toLowerCase())
  )

  const exactMatches = invoicesWithBalance.filter(({ balance }) => balance.eq(txAmountDec))

  // High confidence: invoice number in description, or single exact amount match
  const highConfidenceTarget = invoiceNumberMatch ?? (exactMatches.length === 1 ? exactMatches[0] : null)

  if (highConfidenceTarget) {
    const { inv: fi, balance } = highConfidenceTarget
    if (alreadySuggestedIds.has(fi.id)) return suggestions

    let reasoning: string
    if (fi.status === 'DRAFT') {
      reasoning = `Payment of ${fmtMoney(txAmountDec)} matches draft invoice ${fi.invoiceNumber} (balance ${fmtMoney(balance)}). Confirm to record a payment and activate the invoice.`
    } else if (invoiceNumberMatch) {
      reasoning = `Payment of ${fmtMoney(txAmountDec)} references invoice ${fi.invoiceNumber} (balance ${fmtMoney(balance)}) — confirm before recording a payment.`
    } else {
      reasoning = `Payment of ${fmtMoney(txAmountDec)} exactly matches ${fi.invoiceNumber} balance (${fmtMoney(balance)}) — confirm before recording a payment.`
    }

    suggestions.push({
      userId,
      transactionId: txId,
      invoiceId: fi.id,
      confidence: fi.status === 'DRAFT' ? 'medium' : 'high',
      reasoning: `${reasoning}${conflictNote}`,
    })
    return suggestions
  }

  // Medium confidence — create one suggestion per candidate invoice so user can choose
  const missing = invoicesWithBalance.filter(({ inv: fi }) => !alreadySuggestedIds.has(fi.id))

  for (const { inv: fi, balance } of missing) {
    const diff = txAmountDec.minus(balance)
    const diffNote = diff.eq(0)
      ? 'exact balance match'
      : diff.gt(0)
        ? `${fmtMoney(diff.abs())} over balance`
        : `${fmtMoney(diff.abs())} under balance`

    suggestions.push({
      userId,
      transactionId: txId,
      invoiceId: fi.id,
      confidence: 'medium',
      reasoning: `Payment of ${fmtMoney(txAmountDec)} against ${fi.invoiceNumber} (balance ${fmtMoney(balance)}) — ${diffNote}.${conflictNote}`,
    })
  }

  return suggestions
}

async function getOpenInvoicesForTransaction(tx: {
  id: string
  workspace: {
    type: string
    clientProfile?: {
      invoices: OpenInvoice[]
    } | null
    propertyProfile?: {
      units: {
        leases: {
          invoices: OpenInvoice[]
        }[]
      }[]
      applicants: {
        invoices: OpenInvoice[]
      }[]
    } | null
  } | null
}): Promise<OpenInvoice[]> {
  if (!tx.workspace) return []

  if (tx.workspace.type === 'CLIENT') {
    return tx.workspace.clientProfile?.invoices ?? []
  }

  if (tx.workspace.type === 'PROPERTY') {
    const pp = tx.workspace.propertyProfile
    if (!pp) return []
    const leaseInvoices = pp.units.flatMap(u => u.leases.flatMap(l => l.invoices))
    const applicantInvoices = pp.applicants.flatMap(a => a.invoices)
    return [...leaseInvoices, ...applicantInvoices]
  }

  return []
}

export async function matchInvoicePayments(userId: string, newTxIds: string[]): Promise<void> {
  if (newTxIds.length === 0) return

  const openInvoiceFilter = { status: { in: ['DRAFT', 'SENT', 'PARTIAL', 'OVERDUE'] as ('DRAFT' | 'SENT' | 'PARTIAL' | 'OVERDUE')[] } }
  const invoiceInclude = { lineItems: true, payments: true }

  // Fetch positive transactions on CLIENT or PROPERTY projects, not yet linked
  const txs = await prisma.transaction.findMany({
    where: {
      id: { in: newTxIds },
      ...matchableCredit(userId),
    },
    include: {
      account: { select: { currency: true } },
      invoicePaymentSuggestions: {
        where: { status: 'PENDING' },
        select: { invoiceId: true },
      },
      workspace: {
        include: {
          // CLIENT path
          clientProfile: {
            include: {
              invoices: {
                where: openInvoiceFilter,
                include: invoiceInclude,
              },
            },
          },
          // PROPERTY path
          propertyProfile: {
            include: {
              units: {
                include: {
                  leases: {
                    include: {
                      invoices: {
                        where: openInvoiceFilter,
                        include: invoiceInclude,
                      },
                    },
                  },
                },
              },
              applicants: {
                include: {
                  invoices: {
                    where: openInvoiceFilter,
                    include: invoiceInclude,
                  },
                },
              },
            },
          },
        },
      },
    },
  })

  console.log(`[invoice-matching] called with ${newTxIds.length} txId(s), found ${txs.length} matching transaction(s) for userId=${userId}`)
  if (txs.length === 0) {
    console.log(`[invoice-matching] possible reasons: not positive, not tagged to CLIENT/PROPERTY project, already linked, or pending suggestion exists`)
  }

  const suggestionsToCreate: {
    userId: string
    transactionId: string
    invoiceId: string
    confidence: string
    reasoning: string
  }[] = []

  for (const tx of txs) {
    const openInvoices = await getOpenInvoicesForTransaction(tx as Parameters<typeof getOpenInvoicesForTransaction>[0])

    console.log(`[invoice-matching] tx=${tx.id} amount=${money(tx.amount).toFixed(2)} desc="${tx.description}" project.type=${tx.workspace?.type} openInvoices=${openInvoices.length}`)

    if (openInvoices.length === 0) {
      console.log(`[invoice-matching]   → no open invoices for this project, skipping`)
      continue
    }

    const alreadySuggestedIds = new Set(tx.invoicePaymentSuggestions.map(s => s.invoiceId))

    // Suggestion-only: never create InvoicePayment or mutate Invoice.status here.
    const pureSuggestions = matchTransactionToInvoices({
      txId: tx.id,
      txAmount: tx.amount,
      txCurrency: tx.account.currency,
      txDescription: tx.description,
      txNotes: tx.notes,
      openInvoices,
      alreadySuggestedIds,
      userId,
    })

    for (const suggestion of pureSuggestions) {
      suggestionsToCreate.push(suggestion)
    }
    console.log(`[invoice-matching]   → created ${pureSuggestions.length} suggestion(s) for manual review`)
  }

  if (suggestionsToCreate.length > 0) {
    await prisma.invoicePaymentSuggestion.createMany({
      data: suggestionsToCreate,
      skipDuplicates: true,
    })
    console.log(`[invoice-matching] created ${suggestionsToCreate.length} suggestion(s) for manual review`)
  }
}
