import { z } from 'zod'
import { authedRoute } from '@/lib/api-handler'
import { badRequest, notFound, ok } from '@/lib/api-response'
import { FinanceInputError } from '@/lib/mcp/finance-data'
import { deleteDirectBill, updateDirectBill } from '@/lib/mcp/obligations-data'

const ParamsSchema = z.object({ billId: z.string().min(1).max(128) })

const PatchBodySchema = z.strictObject({
  billNumber: z.string().trim().min(1).max(100).nullable().optional(),
  amount: z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/).optional(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  status: z.enum(['RECEIVED', 'APPROVED', 'PAID', 'VOID']).optional(),
  paidDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
})

function mapError(err: unknown) {
  if (err instanceof FinanceInputError) {
    return err.message === 'Record not found.' ? notFound('Bill not found') : badRequest(err.message)
  }
  throw err
}

export const PATCH = authedRoute<{ billId: string }, z.infer<typeof PatchBodySchema>>({
  paramsSchema: ParamsSchema,
  bodySchema: PatchBodySchema,
  handler: async ({ userId, params, body }) => {
    try {
      return ok({ bill: await updateDirectBill(userId, params.billId, body) })
    } catch (err) {
      return mapError(err)
    }
  },
})

export const DELETE = authedRoute<{ billId: string }>({
  paramsSchema: ParamsSchema,
  handler: async ({ userId, params }) => {
    try {
      return ok(await deleteDirectBill(userId, params.billId))
    } catch (err) {
      return mapError(err)
    }
  },
})
