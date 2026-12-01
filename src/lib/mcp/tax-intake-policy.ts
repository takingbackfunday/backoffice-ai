import { z } from 'zod/v4'

// Ordered by impact on scope. Put evidence requests after the scope questions.
const dimensions = [
  { dimension: 'filing_scope', required: true, carry: false, question: 'What are we preparing for this year: an individual return, one or more business or rental filings, or only an accountant handoff? What period does each filing cover (calendar or fiscal year-end)?' },
  { dimension: 'activities', required: true, carry: true, question: 'What did each business or rental activity actually do to earn income? Which projects and accounts belong to each activity, and which are personal, mixed-use, or out of scope?' },
  { dimension: 'entities', required: true, carry: true, question: 'Who owned and reported each activity this year (individual, joint owners, entity, or trust)? What legal form and tax classification or elections apply, if known?' },
  { dimension: 'locations', required: true, carry: true, question: 'For each filer or activity, in which countries, states/provinces, and cities were they resident, registered, or operating? Include property, staff, inventory, or remote sales locations where relevant, plus effective dates for moves.' },
  { dimension: 'annual_changes', required: false, carry: false, question: 'What changed this year: formation, closure, ownership, locations, elections, business use, or major acquisitions or sales?' },
  { dimension: 'taxes_and_registrations', required: true, carry: false, question: 'For each filer and location, which national/federal, state/provincial, and local returns or registrations are already known? Consider income, franchise/gross receipts, sales/use or VAT/GST, payroll, and property or lodging taxes. What should the preparer verify?' },
  { dimension: 'people_and_payments', required: false, carry: false, question: 'Were there employees, contractors, or owner payments? In which jurisdictions, and are payroll and information returns or withholding records available?' },
  { dimension: 'assets_and_inventory', required: false, carry: false, question: 'Were there rentals, major improvements, asset sales, inventory, or mixed-use assets? Are basis, depreciation, inventory or usage records available?' },
  { dimension: 'cross_border', required: false, carry: false, question: 'Any foreign residence, operations, owners, income, assets, accounts, currency conversion or tax paid abroad for the preparer to review?' },
  { dimension: 'books_and_records', required: true, carry: false, question: 'What accounting method and reporting currency does each filer use, if known? What accounts, business activity or off-platform records are missing, and are statements and prior filings available?' },
  { dimension: 'payments_and_deadlines', required: false, carry: false, question: 'Any known deadlines, extensions, estimated payments, notices, or prior-year carryovers that the preparer should check?' },
] as const

const answer = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('confirmed'), summary: z.string().trim().min(1).max(700) }),
  z.strictObject({ status: z.literal('unknown') }),
])
const optionalAnswer = z.discriminatedUnion('status', [...answer.options, z.strictObject({ status: z.literal('not_applicable') })])
export const intakeAnswersSchema = z.strictObject({
  filing_scope: answer.optional(), activities: answer.optional(), entities: answer.optional(), locations: answer.optional(),
  annual_changes: optionalAnswer.optional(), taxes_and_registrations: answer.optional(), people_and_payments: optionalAnswer.optional(),
  assets_and_inventory: optionalAnswer.optional(), cross_border: optionalAnswer.optional(), books_and_records: answer.optional(),
  payments_and_deadlines: optionalAnswer.optional(),
})
export type IntakeAnswers = z.output<typeof intakeAnswersSchema>

const taxYear = z.number().int().min(2000).max(2100)
const revision = z.uuid()
export const getTaxIntakeSchema = z.strictObject({ taxYear })
export const saveTaxIntakeSchema = getTaxIntakeSchema.extend({
  expectedRevision: revision.nullable().describe('Use the current profile revision from get_tax_intake, or null if none exists.'),
  answers: intakeAnswersSchema.describe('Exact replacement of the year’s profile, including unchanged answers. Omitted answers are removed; {} erases the year’s profile. Save only the user-approved, non-sensitive summaries and statuses.'),
})

export const intakeProfileSchema = z.strictObject({
  taxYear, revision, updatedAt: z.iso.datetime(), answers: intakeAnswersSchema,
})
export const saveTaxIntakeOutput = z.strictObject({ taxYear, profile: intakeProfileSchema.nullable() })
const questionSchema = z.strictObject({
  dimension: z.enum(dimensions.map(entry => entry.dimension)),
  question: z.string(),
  requiredForScoping: z.boolean(),
  status: z.enum(['unanswered', 'unknown', 'confirmed', 'not_applicable']),
  priorSuggestion: z.strictObject({ taxYear, summary: z.string() }).nullable(),
})
const rowCount = z.number().int().nonnegative()
export const getTaxIntakeOutput = saveTaxIntakeOutput.extend({
  observations: z.strictObject({
    dateFrom: z.iso.date(), dateTo: z.iso.date(),
    accounts: z.array(z.strictObject({ id: z.string(), name: z.string(), type: z.string(), currency: z.string(), ledgerRows: rowCount })),
    accountsTruncated: z.boolean(),
    projects: z.array(z.strictObject({
      id: z.string(), name: z.string(), type: z.string(), isActive: z.boolean(), ledgerRows: rowCount,
      propertyLocation: z.strictObject({ city: z.string().nullable(), state: z.string().nullable(), country: z.string() }).nullable(),
    })),
    projectsTruncated: z.boolean(),
  }),
  questions: z.array(questionSchema),
  nextQuestions: z.array(questionSchema),
  guidance: z.array(z.string()),
})

type Profile = z.output<typeof intakeProfileSchema>

export function intakeQuestions(profile: Profile | null, prior: Profile | null) {
  const questions: z.output<typeof questionSchema>[] = dimensions.map(({ dimension, question, required, carry }) => {
    const current = profile?.answers[dimension]
    const past = prior?.answers[dimension]
    const priorSuggestion = carry && current?.status !== 'confirmed' && prior && past?.status === 'confirmed'
      ? { taxYear: prior.taxYear, summary: past.summary } : null
    return { dimension, question, requiredForScoping: required, status: current?.status ?? 'unanswered', priorSuggestion }
  })
  // Ask new questions before circling back to known unknowns; keep those visible for handoff.
  const nextQuestions = questions.filter(q => q.status === 'unanswered').slice(0, 3)
  return { questions, nextQuestions }
}
