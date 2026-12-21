import { z } from 'zod'
import { withProjectAlias } from '@/lib/project-fields'
import { authedRoute } from '@/lib/api-handler'
import { badRequest, created, notFound } from '@/lib/api-response'
import { FinanceInputError } from '@/lib/mcp/finance-data'
import { createDirectBill } from '@/lib/mcp/obligations-data'

// Direct bills (Checkpoint D1, SDD §3.11): payable evidence for an owned
// vendor + project, no work order required. Bills never enter the P&L,
// tax close or cash flow.

const BodySchema = withProjectAlias(z.strictObject({
  vendorId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128),
  billNumber: z.string().trim().min(1).max(100).nullable().optional(),
  amount: z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
}), 'canonical')

export const POST = authedRoute<Record<string, never>, z.infer<typeof BodySchema>>({
  bodySchema: BodySchema,
  handler: async ({ userId, body }) => {
    try {
      const bill = await createDirectBill(userId, {
        vendorId: body.vendorId,
        projectId: body.projectId,
        billNumber: body.billNumber,
        amount: body.amount,
        issueDate: body.issueDate,
        dueDate: body.dueDate,
        notes: body.notes,
      })
      return created(bill)
    } catch (err) {
      if (err instanceof FinanceInputError) {
        return err.message === 'Record not found.' ? notFound('Vendor or project not found') : badRequest(err.message)
      }
      throw err
    }
  },
})
