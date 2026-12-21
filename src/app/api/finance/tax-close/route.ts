import { z } from 'zod'
import { ok, created, badRequest } from '@/lib/api-response'
import { createTaxClose, listTaxCloses } from '@/lib/tax-close/service'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'
import { readJsonBody, taxCloseRoute } from './_lib'

// Legacy service target: canonical `projectId` normalizes to `workspaceId`.
const CreateCloseSchema = withProjectAlias(z.object({
  taxYear: z.number().int().min(2000).max(2100),
  workspaceId: z.string().min(1).nullish(),
  filingOwner: z.string().max(200).nullish(),
  accountIds: z.array(z.string().min(1)).min(1).max(100),
}))

export const GET = taxCloseRoute(async ({ userId }) => {
  return ok((await listTaxCloses(userId)).map(row => withProjectId(row)))
})

export const POST = taxCloseRoute(async ({ userId, request }) => {
  const raw = await readJsonBody(request)
  const parsed = CreateCloseSchema.safeParse(raw)
  if (!parsed.success) {
    return badRequest(parsed.error.issues.map(i => i.message).join('; '))
  }
  return created(withProjectId(await createTaxClose(userId, parsed.data)))
})
