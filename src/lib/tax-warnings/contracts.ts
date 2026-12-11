import { z } from 'zod/v4'

export const taxWarningsInput = z.strictObject({
  year: z.number().int().min(2000).max(2100),
  limit: z.number().int().min(1).max(100).default(30),
  offset: z.number().int().min(0).max(200_000).default(0),
  grouped: z.boolean().optional().describe('MCP calls default to true (grouped by code with materiality tiers); false returns the exact legacy flat rows.'),
  code: z.string().trim().min(1).max(100).optional().describe('Optional warning code filter, e.g. PROPERTY_TAX_UNATTRIBUTED. In flat mode returns only that code\'s rows; in grouped mode exactly one group.'),
})

export const taxWarningOutput = z.strictObject({ code: z.string(), severity: z.enum(['warning', 'info']), transactionIds: z.array(z.string()),
  transactionCount: z.number().int(), totalCents: z.number().int(), currency: z.string(), message: z.string(), deepLink: z.string(),
  appUrl: z.string().optional() })

export const groupedWarningOutput = z.strictObject({ code: z.string(), severity: z.enum(['warning', 'info']),
  materiality: z.enum(['HIGH', 'MEDIUM', 'DE_MINIMIS']), totalCents: z.number().int(), currency: z.string(), message: z.string(),
  deepLink: z.string(), appUrl: z.string().optional(), transactionCount: z.number().int(),
  sampleTransactionIds: z.array(z.string()), hasMoreTransactions: z.boolean() })

export const scopedTaxWarningsOutput = z.strictObject({ warningCount: z.number().int(), warnings: z.array(taxWarningOutput), unavailable: z.string().optional() })

export const groupedScopedTaxWarningsOutput = z.strictObject({ warningCount: z.number().int(), groupCount: z.number().int(),
  groups: z.array(groupedWarningOutput), deMinimisGroupCount: z.number().int(), unavailable: z.string().optional() })

export const taxWarningsOutput = z.strictObject({
  year: z.number().int(), warningCount: z.number().int(), nextOffset: z.number().int().nullable(),
  warnings: z.array(taxWarningOutput),
})

export const groupedTaxWarningsOutput = z.strictObject({
  year: z.number().int(), warningCount: z.number().int(), groupCount: z.number().int(), nextOffset: z.number().int().nullable(),
  groups: z.array(groupedWarningOutput),
})
