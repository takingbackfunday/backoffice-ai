import { z } from 'zod'
import { ok, badRequest } from '@/lib/api-response'
import { freezeTaxClose, taxCloseExportPath } from '@/lib/tax-close/report'
import { readJsonBody, taxCloseRoute } from '../../_lib'

const BodySchema = z.object({
  isDraft: z.boolean().optional(),
})

export const POST = taxCloseRoute(async ({ userId, request, params }) => {
  const parsed = BodySchema.safeParse(await readJsonBody(request).then(body => body ?? {}))
  if (!parsed.success) {
    return badRequest(parsed.error.issues.map(i => i.message).join('; '))
  }
  const frozen = await freezeTaxClose(userId, params.closeId, { createdByUserId: userId, isDraft: parsed.data.isDraft })
  return ok({
    snapshotId: frozen.id,
    revision: frozen.revision,
    contentHash: frozen.contentHash,
    isDraft: frozen.isDraft,
    taxMapVersion: frozen.taxMapVersion,
    createdAt: frozen.createdAt,
    downloadPath: taxCloseExportPath(frozen.id),
  })
})
