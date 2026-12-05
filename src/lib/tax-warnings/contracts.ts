import { z } from 'zod/v4'

export const taxWarningsInput = z.strictObject({
  year: z.number().int().min(2000).max(2100),
  limit: z.number().int().min(1).max(100).default(30),
  offset: z.number().int().min(0).max(200_000).default(0),
})

export const taxWarningOutput = z.strictObject({ code: z.string(), severity: z.enum(['warning', 'info']), transactionIds: z.array(z.string()),
  transactionCount: z.number().int(), totalCents: z.number().int(), currency: z.string(), message: z.string(), deepLink: z.string() })

export const scopedTaxWarningsOutput = z.strictObject({ warningCount: z.number().int(), warnings: z.array(taxWarningOutput), unavailable: z.string().optional() })

export const taxWarningsOutput = z.strictObject({
  year: z.number().int(), warningCount: z.number().int(), nextOffset: z.number().int().nullable(),
  warnings: z.array(taxWarningOutput),
})
