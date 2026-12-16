import Decimal from 'decimal.js'
import { getUserBusinessType } from '@/lib/business-type'
import { computeInvoiceTotals, deriveInvoiceStatus } from '@/lib/invoice-status'
import { money } from '@/lib/money'
import { DomainError, invalid, missing } from './errors'
import { day, ownedAccounts, type Scope, type Tx } from './scope'
import { linked, loadRows, type BankRecord } from './records'

/**
 * Stage C C3 (HA-C1): freelancer invoice follow-up drafts. Read-only.
 *
 * `getInvoiceCandidateCredits` finds unlinked positive bank credits in the
 * selected accounts/dates that could be a payment for an owned CLIENT
 * invoice. The accounting assignment (role) is the only treatment signal:
 * credits assigned to this invoice's client project are candidates; credits
 * assigned to another project, or to PERSONAL / SHARED_OVERHEAD, are
 * excluded. Unassigned credits (null / legacy UNATTRIBUTED) are surfaced as
 * AMBIGUOUS only when objectively plausible (exact balance match or an
 * invoice-number reference); the owner is asked once per such row.
 *
 * `buildReminderDraft` returns an editable draft tagged DRAFT_NOT_SENT.
 * Nothing in this module sends email; dispatch is Stage D.
 */

export type CandidateAssignment = 'ASSIGNED_TO_CLIENT' | 'AMBIGUOUS_UNASSIGNED'

export type CandidateCredit = {
  id: string
  date: string
  description: string
  amount: string
  currency: string
  account: string
  accountId: string
  assignment: CandidateAssignment
  exactBalanceMatch: boolean
  referencesInvoice: boolean
  possibleDuplicate: boolean
}

export type InvoiceSummary = {
  id: string
  invoiceNumber: string
  status: string
  currency: string
  total: string
  paid: string
  balance: string
  dueDate: string
  issued: boolean
  canDraft: boolean
  reason: string | null
  clientName: string
  recipientEmail: string | null
  overdue: boolean
}

export type ExcludedCounts = {
  linked: number
  split: number
  currency: number
  personalOrOverhead: number
  otherProject: number
  unassigned: number
  total: number
}

export type CandidateFlags = {
  exactBalanceMatch: boolean
  referencesInvoice: boolean
  possibleDuplicate: boolean
}

/** Pure flags shared by the domain and the unit tests. */
export function candidateFlags(
  row: Pick<BankRecord, 'amount' | 'description' | 'importOverlap'>,
  balance: Decimal,
  invoiceNumber: string,
): CandidateFlags {
  return {
    exactBalanceMatch: money(row.amount).eq(money(balance)),
    referencesInvoice:
      !!invoiceNumber && row.description.toLowerCase().includes(invoiceNumber.toLowerCase()),
    possibleDuplicate: row.importOverlap,
  }
}

/** Whole days past the due date (UTC calendar days); 0 when not past due. */
export function daysOverdue(dueDay: string, now: Date = new Date()): number {
  const today = now.toISOString().slice(0, 10)
  if (dueDay >= today) return 0
  return Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDay}T00:00:00Z`)) / 86_400_000)
}

async function requireFreelance(db: Tx, userId: string) {
  if (await getUserBusinessType(userId, db) !== 'freelance') {
    throw new DomainError('Freelancer follow-up requires Freelance.', 409, 'BUSINESS_TYPE_MISMATCH')
  }
}

async function loadClientInvoice(db: Tx, userId: string, invoiceId: string, now: Date) {
  const invoice = await db.invoice.findFirst({
    where: { id: invoiceId, clientProfile: { workspace: { userId } } },
    select: {
      id: true, invoiceNumber: true, status: true, issueDate: true, dueDate: true, currency: true,
      lineItems: { select: { quantity: true, unitPrice: true, forgivenAt: true } },
      payments: { select: { amount: true, voidedAt: true } },
      clientProfile: { select: {
        contactName: true, company: true, email: true,
        workspace: { select: { id: true, name: true } },
      } },
    },
  })
  if (!invoice || !invoice.clientProfile) throw missing()
  const status = deriveInvoiceStatus(invoice, now)
  const { total, paid, balance } = computeInvoiceTotals(invoice)
  const dueDay = day(invoice.dueDate)
  const issued = status === 'SENT' || status === 'PARTIAL' || status === 'OVERDUE'
  const canDraft = issued && balance.gt(0)
  const reason = status === 'DRAFT' ? 'This invoice has not been issued yet.'
    : status === 'VOID' ? 'This invoice is void.'
    : balance.lte(0) ? 'This invoice has no outstanding balance.'
    : null
  const summary: InvoiceSummary = {
    id: invoice.id, invoiceNumber: invoice.invoiceNumber, status, currency: invoice.currency,
    total: total.toFixed(2), paid: paid.toFixed(2), balance: balance.toFixed(2),
    dueDate: dueDay, issued, canDraft, reason,
    clientName: invoice.clientProfile.company || invoice.clientProfile.contactName ||
      invoice.clientProfile.workspace.name,
    recipientEmail: invoice.clientProfile.email || null,
    overdue: dueDay < now.toISOString().slice(0, 10) && balance.gt(0),
  }
  return { balance, summary, clientProjectId: invoice.clientProfile.workspace.id }
}

export async function getInvoiceCandidateCredits(
  db: Tx, userId: string, invoiceId: string, scope: Scope, now: Date = new Date(),
) {
  await requireFreelance(db, userId)
  if (!invoiceId) throw invalid('Choose an invoice.')
  await ownedAccounts(db, userId, scope)
  const { balance, summary, clientProjectId } = await loadClientInvoice(db, userId, invoiceId, now)
  const { rows, truncated } = await loadRows(db, userId, scope)
  const excluded: ExcludedCounts = { linked: 0, split: 0, currency: 0, personalOrOverhead: 0,
    otherProject: 0, unassigned: 0, total: 0 }
  const candidates: CandidateCredit[] = []
  for (const row of rows) {
    if (!row.amount.gt(0)) continue
    if (linked(row)) { excluded.linked += 1; continue }
    if (row.splits.length) { excluded.split += 1; continue }
    if (row.account.currency !== summary.currency) { excluded.currency += 1; continue }
    const role = row.workspace?.accountingRole
    const flags = candidateFlags(row, balance, summary.invoiceNumber)
    if (role === 'PERSONAL' || role === 'SHARED_OVERHEAD') { excluded.personalOrOverhead += 1; continue }
    if (role === 'STANDARD') {
      if (row.workspaceId !== clientProjectId) { excluded.otherProject += 1; continue }
      candidates.push(toCredit(row, 'ASSIGNED_TO_CLIENT', flags))
      continue
    }
    // Unassigned (null / legacy UNATTRIBUTED): only objectively plausible
    // credits become ambiguous candidates; the rest stay unassigned noise.
    if (flags.exactBalanceMatch || flags.referencesInvoice) {
      candidates.push(toCredit(row, 'AMBIGUOUS_UNASSIGNED', flags))
      continue
    }
    excluded.unassigned += 1
  }
  candidates.sort((a, b) =>
    Number(b.exactBalanceMatch) - Number(a.exactBalanceMatch) ||
    Number(b.referencesInvoice) - Number(a.referencesInvoice) ||
    a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  excluded.total = excluded.linked + excluded.split + excluded.currency +
    excluded.personalOrOverhead + excluded.otherProject + excluded.unassigned
  return {
    invoice: summary,
    candidates,
    ambiguousCount: candidates.filter(c => c.assignment === 'AMBIGUOUS_UNASSIGNED').length,
    excluded,
    truncated,
    scope: { accountIds: [...scope.accountIds], periodStart: scope.periodStart, periodEnd: scope.periodEnd },
  }
}

function toCredit(row: BankRecord, assignment: CandidateAssignment, flags: CandidateFlags): CandidateCredit {
  return {
    id: row.id, date: day(row.date), description: row.description,
    amount: row.amount.toFixed(2), currency: row.account.currency,
    account: row.account.name, accountId: row.accountId, assignment, ...flags,
  }
}

/** Pure draft assembly — unit-tested; never sends. */
export function assembleDraft(summary: InvoiceSummary, candidates: CandidateCredit[], now: Date = new Date()) {
  const overdueDays = summary.overdue ? daysOverdue(summary.dueDate, now) : 0
  const subject = summary.overdue
    ? `Overdue: invoice ${summary.invoiceNumber} for ${summary.balance} ${summary.currency}`
    : `Reminder: invoice ${summary.invoiceNumber} for ${summary.balance} ${summary.currency}`
  const warnings = candidates.length
    ? `\nBefore you send: Backoffice found ${candidates.length} possible matching bank ` +
      `${candidates.length === 1 ? 'credit' : 'credits'} in the selected accounts and dates. ` +
      `Review ${candidates.length === 1 ? 'it' : 'them'} in Backoffice first — the money may already have arrived.\n`
    : ''
  const body =
`Hello ${summary.clientName},

This is a friendly reminder that invoice ${summary.invoiceNumber} for ` +
`${summary.balance} ${summary.currency} was due on ${summary.dueDate}` +
`${overdueDays ? ` and is now ${overdueDays} ${overdueDays === 1 ? 'day' : 'days'} overdue` : ''}.
${warnings}
If you have already paid, thank you — please ignore this message and let me know so I can update my records.

Thank you for your business.

---
Draft — not sent. This text was prepared in Backoffice and has not been emailed.`
  return { subject, body }
}

export async function buildReminderDraft(
  db: Tx, userId: string, invoiceId: string, scope: Scope, now: Date = new Date(),
) {
  const { invoice, candidates } = await getInvoiceCandidateCredits(db, userId, invoiceId, scope, now)
  if (!invoice.canDraft) {
    throw new DomainError(`Only issued unpaid invoices can be drafted.${invoice.reason ? ` ${invoice.reason}` : ''}`)
  }
  const { subject, body } = assembleDraft(invoice, candidates, now)
  return {
    status: 'DRAFT_NOT_SENT' as const,
    invoice, candidateCredits: candidates,
    recipientEmail: invoice.recipientEmail,
    recipientName: invoice.clientName,
    subject, body,
  }
}

/** Open (issued, unpaid) CLIENT invoices for the freelancer picker. */
export async function listOpenClientInvoices(db: Tx, userId: string, now: Date = new Date()) {
  await requireFreelance(db, userId)
  const invoices = await db.invoice.findMany({
    where: { status: { notIn: ['DRAFT', 'VOID'] }, clientProfile: { workspace: { userId } } },
    select: {
      id: true, invoiceNumber: true, status: true, dueDate: true, currency: true,
      lineItems: { select: { quantity: true, unitPrice: true, forgivenAt: true } },
      payments: { select: { amount: true, voidedAt: true } },
      clientProfile: { select: {
        contactName: true, company: true, workspace: { select: { id: true, name: true } },
      } },
    },
    orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
  })
  const out = []
  for (const invoice of invoices) {
    const status = deriveInvoiceStatus(invoice, now)
    const { balance } = computeInvoiceTotals(invoice)
    if (!balance.gt(0) || status === 'PAID') continue
    out.push({
      id: invoice.id, invoiceNumber: invoice.invoiceNumber, status,
      currency: invoice.currency, balance: balance.toFixed(2), dueDate: day(invoice.dueDate),
      clientName: invoice.clientProfile?.company || invoice.clientProfile?.contactName ||
        invoice.clientProfile?.workspace.name || '',
      projectId: invoice.clientProfile?.workspace.id ?? null,
    })
  }
  return { invoices: out }
}
