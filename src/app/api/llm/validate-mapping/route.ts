import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { DEEPSEEK_MODEL } from '@/lib/llm/openrouter'
import { getLlmProvider } from '@/lib/llm/provider-adapter'
import { ok, badRequest, unauthorized, forbidden, serverError } from '@/lib/api-response'
import { resolveIsTenantRole } from '@/lib/role-guard'
import { logger } from '@/lib/log'
import { prisma } from '@/lib/prisma'
import { parsePreferences } from '@/types/preferences'
import { shouldValidateCsvMappingWithAi } from '@/lib/ai-settings'

const BodySchema = z.object({
  headers: z.array(z.string()),
  sampleRows: z.array(z.record(z.string())),
  mapping: z.object({
    dateCol: z.string().optional(),
    amountCol: z.string().optional(),
    descCol: z.string().optional(),
    notesCol: z.string().optional(),
    dateFormat: z.string().optional(),
    amountSign: z.string().optional(),
  }),
})

const ColResultSchema = z.object({
  col: z.string().nullable(),
  confidence: z.number(),
  reason: z.string().optional().default(''),
})
export const ValidationResultSchema = z.object({
  dateCol: ColResultSchema,
  amountCol: ColResultSchema,
  descCol: ColResultSchema,
  notesCol: ColResultSchema,
  amountSign: z
    .object({
      value: z.preprocess(
        value => typeof value === 'string' && value.trim().toLowerCase() === 'invert' ? 'inverted' : value,
        z.enum(['normal', 'inverted']),
      ),
      confidence: z.number(),
      reason: z.string().optional().default(''),
    })
    .optional(),
})

export async function POST(request: Request) {
  try {
    const { userId, sessionClaims } = await auth()
    if (!userId) return unauthorized()
    if (await resolveIsTenantRole(userId, sessionClaims)) return forbidden()

    // Server-side one-time CSV consent: never send sample rows without stored opt-in.
    const pref = await prisma.userPreference.findUnique({ where: { userId }, select: { data: true } })
    if (!shouldValidateCsvMappingWithAi(parsePreferences(pref?.data))) {
      return forbidden('AI column help is off. Turn it on in Upload or Settings to send sample rows.')
    }

    const body = await request.json()
    const parsed = BodySchema.safeParse(body)
    if (!parsed.success) {
      return badRequest('Invalid request body')
    }

    const { headers, sampleRows, mapping } = parsed.data
    const first20 = sampleRows.slice(0, 20)

    // Extract sample values from the detected amount column for sign inference
    const amountColName = mapping.amountCol
    const sampleAmounts = amountColName ? first20.map((r) => r[amountColName]).filter(Boolean).slice(0, 5) : []

    const prompt = `You are a bank CSV expert. Given column headers and sample rows from a bank CSV, validate the column mapping AND detect the amount sign convention.

Headers: ${JSON.stringify(headers)}
Sample rows (${first20.length} rows shown as JSON array): ${JSON.stringify(first20)}

Proposed mapping:
  date column: ${mapping.dateCol ? JSON.stringify(mapping.dateCol) : 'null'}
  amount column: ${mapping.amountCol ? JSON.stringify(mapping.amountCol) : 'null'}
  description column: ${mapping.descCol ? JSON.stringify(mapping.descCol) : 'null'}
  notes column: ${mapping.notesCol ? JSON.stringify(mapping.notesCol) : 'null'}
  amount sign: ${mapping.amountSign ?? 'unknown'}

Sample amount values: ${JSON.stringify(sampleAmounts)}

Respond with ONLY a JSON object — no markdown, no explanation:
{
  "dateCol":    { "col": "<column name or null>", "confidence": <0-100>, "reason": "<one sentence>" },
  "amountCol":  { "col": "<column name or null>", "confidence": <0-100>, "reason": "<one sentence>" },
  "descCol":    { "col": "<column name or null>", "confidence": <0-100>, "reason": "<one sentence>" },
  "notesCol":   { "col": "<column name or null>", "confidence": <0-100>, "reason": "<one sentence>" },
  "amountSign": { "value": "<normal or inverted>", "confidence": <0-100>, "reason": "<one sentence>" }
}

Rules:
- For column fields: if correct echo the same column with confidence 80-100; if wrong suggest a better one with lower confidence; if absent set col to null.
- For amountSign: "normal" means expenses are negative (e.g. -45.00), "inverted" means expenses are positive (e.g. 45.00 for a debit). Look at the sample amounts — if typical purchases/debits appear as positive numbers, use "inverted".`

    const raw = await getLlmProvider().chat([{ role: 'user', content: prompt }], DEEPSEEK_MODEL, 4096, 30_000)

    // Strip markdown fences if present
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
    const result = JSON.parse(cleaned)

    const validated = ValidationResultSchema.safeParse(result)
    if (!validated.success) {
      logger.error('llm-validate-mapping', 'invalid LLM output shape', { issues: validated.error.issues.length })
      return serverError('AI validation returned an unexpected format')
    }
    return ok(validated.data)
  } catch (err) {
    logger.error('llm-validate-mapping', 'POST error', { message: err instanceof Error ? err.message : String(err) })
    return serverError()
  }
}
