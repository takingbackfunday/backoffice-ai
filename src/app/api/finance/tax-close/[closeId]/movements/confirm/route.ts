import { z } from 'zod/v4'
import { badRequest, ok } from '@/lib/api-response'
import { confirmMovementMatch } from '@/lib/tax-close/service'
import { readJsonBody, taxCloseRoute } from '../../../_lib'

const BodySchema = z.strictObject({
  confirmed: z.literal(true),
  expectedUpdatedAt: z.iso.datetime({ precision: 3 }),
  reviewHash: z.string().regex(/^[a-f0-9]{64}$/),
  kind: z.enum(['TRANSFER', 'CARD_SETTLEMENT']),
  fromTransactionId: z.string().trim().min(1).max(200),
  toTransactionId: z.string().trim().min(1).max(200),
  matchedCents: z.int().positive().max(999_999_999_999),
})

export const POST = taxCloseRoute(async ({ userId, params, request }) => {
  const parsed = BodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest('Scan again and confirm one reviewed match.')
  return ok(await confirmMovementMatch(userId, { ...parsed.data, closeId: params.closeId }))
}, { attended: true })
