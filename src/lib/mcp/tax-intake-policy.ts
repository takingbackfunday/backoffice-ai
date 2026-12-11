import { z } from 'zod/v4'

// Ordered by impact on scope. Put evidence requests after the scope questions.
// Each prompt asks one plain-English question (MX-R3.2); dimension keys and
// required/carry flags are unchanged so saved profiles stay compatible.
const dimensions = [
  { dimension: 'filing_scope', required: true, carry: false, question: 'What are we preparing this year — a rental schedule, a separate business return, or a handoff package for your CPA?' },
  { dimension: 'activities', required: true, carry: true, question: 'What does each business or rental activity do to earn income, and which accounts belong to each one?' },
  { dimension: 'entities', required: true, carry: true, question: 'Are these properties owned in your personal name, jointly with a spouse, or inside an LLC or trust?' },
  { dimension: 'locations', required: true, carry: true, question: 'Which states or territories (such as Texas or Puerto Rico) did you live in or own rental properties in this year?' },
  { dimension: 'annual_changes', required: false, carry: false, question: 'Did anything change this year — a new property, a sale, a move, or a change in who owns what?' },
  { dimension: 'taxes_and_registrations', required: true, carry: false, question: 'Which tax returns do you already know you file — federal, state, Puerto Rico, or local property tax?' },
  { dimension: 'people_and_payments', required: false, carry: false, question: 'Did you pay anyone this year — employees, contractors, or yourself — and are payroll or 1099 records available?' },
  { dimension: 'assets_and_inventory', required: false, carry: false, question: 'Did you buy, sell, or improve any property or equipment this year, and do you have those records handy?' },
  { dimension: 'cross_border', required: false, carry: false, question: 'Did you live, earn money, or keep accounts outside the United States this year?' },
  { dimension: 'books_and_records', required: true, carry: false, question: 'Do you keep books on a cash or accrual basis, and are bank statements and prior-year returns available?' },
  { dimension: 'payments_and_deadlines', required: false, carry: false, question: 'Are there any deadlines, extensions, estimated payments, or IRS notices we should flag for your CPA?' },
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
      accountingRole: z.string().nullable().optional(),
      propertyLocation: z.strictObject({ city: z.string().nullable(), state: z.string().nullable(), country: z.string() }).nullable(),
    })),
    projectsTruncated: z.boolean(),
  }),
  questions: z.array(questionSchema),
  nextQuestions: z.array(questionSchema),
  suggestedFollowUps: z.array(z.strictObject({ code: z.string(), clue: z.string(), prompt: z.string() })),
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
  // Two at a time keeps the conversation calm (MX-R3.2).
  const nextQuestions = questions.filter(q => q.status === 'unanswered').slice(0, 2)
  return { questions, nextQuestions }
}

export type IntakeFollowUp = { code: string; clue: string; prompt: string }
export type IntakeObservations = z.output<typeof getTaxIntakeOutput>['observations']

// Clue-triggered follow-ups only: a clue never establishes residence, nexus,
// or a filing duty, and never auto-saves an answer.
export function detectIntakeFollowUpClues(observations: IntakeObservations): IntakeFollowUp[] {
  const followUps: IntakeFollowUp[] = []
  const prPattern = /\b(pr|puerto rico|banco pr|popular|dos marinas)\b/i
  const prClueNames = [
    ...observations.accounts.filter(account => prPattern.test(account.name)).map(account => account.name),
    ...observations.projects.filter(project => prPattern.test(project.name) || project.propertyLocation?.state === 'PR')
      .map(project => project.name),
  ]
  if (prClueNames.length) {
    followUps.push({
      code: 'PUERTO_RICO_FOOTPRINT',
      clue: `Account or project names suggest Puerto Rico activity: ${[...new Set(prClueNames)].join(', ')}.`,
      prompt: 'Some activity looks Puerto Rico-related. Should your CPA also review Puerto Rico (Hacienda) filing alongside your U.S. federal return?',
    })
  }
  const totalProjectRows = observations.projects.reduce((sum, project) => sum + project.ledgerRows, 0)
  const unattributed = observations.projects.filter(project =>
    project.accountingRole === 'UNATTRIBUTED' || project.name.trim().toUpperCase() === 'UNATTRIBUTED')
  const unattributedRows = unattributed.reduce((sum, project) => sum + project.ledgerRows, 0)
  if (totalProjectRows > 0 && unattributedRows / totalProjectRows > 0.25) {
    followUps.push({
      code: 'HIGH_UNATTRIBUTED_SHARE',
      clue: `Projects marked UNATTRIBUTED hold ${unattributedRows} of ${totalProjectRows} sampled project rows this year.`,
      prompt: 'A large share of rows still sits in an unattributed bucket. Would you like help sorting those into the right properties before your CPA sees them?',
    })
  }
  return followUps
}
