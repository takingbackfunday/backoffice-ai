import { randomUUID } from 'node:crypto'
import type { z } from 'zod/v4'
import { prisma } from '@/lib/prisma'
import { FinanceInputError } from './finance-data'
import {
  type getTaxIntakeSchema, type getTaxIntakeOutput, type saveTaxIntakeSchema, type saveTaxIntakeOutput,
  detectIntakeFollowUpClues, intakeProfileSchema, intakeQuestions,
} from './tax-intake-policy'

export function taxIntakeEnabled() {
  return process.env.MCP_TAX_INTAKE_ENABLED === '1'
}

const SAMPLE_LIMIT = 100
const profileSelect = { taxYear: true, revision: true, answers: true, updatedAt: true } as const

function serializeProfile(row: { taxYear: number; revision: string; answers: unknown; updatedAt: Date } | null) {
  return row && intakeProfileSchema.parse({ ...row, updatedAt: row.updatedAt.toISOString() })
}

export async function getTaxIntake(userId: string, { taxYear }: z.output<typeof getTaxIntakeSchema>): Promise<z.output<typeof getTaxIntakeOutput>> {
  const dateFrom = `${taxYear}-01-01`
  const dateTo = `${taxYear}-12-31`
  const date = { gte: new Date(dateFrom), lt: new Date(`${taxYear + 1}-01-01`) }
  const [saved, previous, accounts, projects] = await Promise.all([
    prisma.taxIntakeProfile.findUnique({ where: { userId_taxYear: { userId, taxYear } }, select: profileSelect }),
    prisma.taxIntakeProfile.findFirst({ where: { userId, taxYear: { lt: taxYear } }, orderBy: { taxYear: 'desc' }, select: profileSelect }),
    prisma.account.findMany({
      where: { userId }, take: SAMPLE_LIMIT + 1, orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, type: true, currency: true, _count: { select: { transactions: { where: { date } } } } },
    }),
    prisma.workspace.findMany({
      where: { userId }, take: SAMPLE_LIMIT + 1, orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }],
      select: {
        id: true, name: true, type: true, isActive: true, accountingRole: true,
        propertyProfile: { select: { city: true, state: true, country: true } },
        _count: { select: { transactions: { where: { date, account: { userId } } } } },
      },
    }),
  ])
  const profile = serializeProfile(saved)
  const observations: z.output<typeof getTaxIntakeOutput>['observations'] = {
    dateFrom, dateTo, accountsTruncated: accounts.length > SAMPLE_LIMIT, projectsTruncated: projects.length > SAMPLE_LIMIT,
    accounts: accounts.slice(0, SAMPLE_LIMIT).map(({ _count, ...account }) => ({ ...account, ledgerRows: _count.transactions })),
    projects: projects.slice(0, SAMPLE_LIMIT).map(({ _count, propertyProfile, ...project }) => ({ ...project, propertyLocation: propertyProfile, ledgerRows: _count.transactions })),
  }
  return {
    taxYear, profile, ...intakeQuestions(profile, serializeProfile(previous)),
    observations,
    suggestedFollowUps: detectIntakeFollowUpClues(observations),
    guidance: [
      'Summarize useful bookkeeping clues as hypotheses, then ask the next questions in small batches. Track answers and skips in the conversation even without memory. Ask what changed before reusing prior-year suggestions. Surface unresolved items for the preparer.',
      'These are samples of current Backoffice accounts and projects, with calendar-year ledger row counts only. They do not establish filing scope, statement coverage, reconciliation, tax residence, nexus, or any requirement to file. No activity does not imply no obligation. Confirm fiscal periods and off-platform activity separately.',
      'Separate each filer and activity. Distinguish confirmed facts, open questions, and potential national/federal, regional, or local obligations for the preparer to verify. A completed intake is not filing or handoff approval.',
      'Do not ask for taxpayer identifiers, precise addresses, account numbers, credentials, or documents in chat. Show the exact summaries to be retained or removed and get explicit consent before calling save_tax_intake; do not save inferred values or silently carry forward prior answers.',
    ],
  }
}

export async function saveTaxIntake(userId: string, { taxYear, expectedRevision, answers }: z.output<typeof saveTaxIntakeSchema>): Promise<z.output<typeof saveTaxIntakeOutput>> {
  const stale = () => new FinanceInputError('Tax intake changed. Reload get_tax_intake and confirm the revised profile before saving.')
  const key = { userId, taxYear }
  if (Object.keys(answers).length === 0) {
    if (!expectedRevision) throw new FinanceInputError('To erase a saved tax intake, provide its current revision.')
    const { count } = await prisma.taxIntakeProfile.deleteMany({ where: { ...key, revision: expectedRevision } })
    if (count !== 1) throw stale()
    return { taxYear, profile: null }
  }
  const data = { revision: randomUUID(), answers }
  let row
  try {
    // A single compare-and-swap statement for each path; concurrent edits cannot overwrite a newer profile.
    row = expectedRevision === null
      ? await prisma.taxIntakeProfile.create({ data: { ...key, ...data }, select: profileSelect })
      : await prisma.taxIntakeProfile.update({ where: { userId_taxYear: key, revision: expectedRevision }, data, select: profileSelect })
  } catch (cause) {
    const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
    if (code === 'P2002' || code === 'P2025') throw stale()
    throw cause
  }
  return { taxYear, profile: serializeProfile(row) }
}
