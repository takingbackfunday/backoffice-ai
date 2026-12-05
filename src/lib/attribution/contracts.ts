import { z } from 'zod/v4'

export const attributionPreviewInput = z.strictObject({
  year: z.number().int().min(2000).max(2100),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).max(20_000).default(0),
})

export const attributionPreviewOutput = z.object({
  year: z.number().int(),
  suggestionCount: z.number().int(), exceptionCount: z.number().int(),
  nextOffset: z.number().int().nullable(),
  suggestions: z.array(z.object({
    transactionId: z.string(), targetWorkspaceId: z.string(), confidence: z.enum(['HIGH', 'MEDIUM']),
    evidence: z.array(z.string()), amount: z.string(), currency: z.string(),
  })),
  exceptions: z.array(z.object({ transactionId: z.string(), reason: z.enum(['LINKED_RECORD', 'AMBIGUOUS', 'NO_SIGNAL']) })),
})

export type AttributionPreviewInput = z.output<typeof attributionPreviewInput>
export type AttributionPreview = z.output<typeof attributionPreviewOutput>
