import { z } from 'zod'
import { created, badRequest } from '@/lib/api-response'
import { upsertStatementPeriod } from '@/lib/tax-close/service'
import { readJsonBody, taxCloseRoute } from '../../_lib'

const cents = z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000)

const LineSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountCents: cents,
  reference: z.string().max(500).nullish(),
  transactionId: z.string().min(1).nullish(),
})

const TimingSchema = z.object({
  amountCents: cents,
  reason: z.string().min(1).max(500),
  clearedByTransactionId: z.string().min(1).nullish(),
})

const BodySchema = z.object({
  accountId: z.string().min(1),
  period: z.string().regex(/^\d{4}-\d{2}$/),
  openingBalanceCents: cents,
  closingBalanceCents: cents,
  sourceEvidence: z.string().max(1000).nullish(),
  lines: z.array(LineSchema).min(0).max(500).default([]),
  timingItems: z.array(TimingSchema).max(100).default([]),
})

export const POST = taxCloseRoute(async ({ userId, request, params }) => {
  const parsed = BodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) {
    return badRequest(parsed.error.issues.map(i => i.message).join('; '))
  }
  const result = await upsertStatementPeriod(userId, { ...parsed.data, closeId: params.closeId })
  return created(result)
})
