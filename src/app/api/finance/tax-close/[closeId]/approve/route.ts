import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { approveFinalTaxClose, taxCloseExportPath } from '@/lib/tax-close/report'
import { TaxCloseServiceError } from '@/lib/tax-close/service'
import { readJsonBody, taxCloseRoute } from '../../_lib'

const Approval = z.strictObject({ previewHash: z.string().regex(/^[0-9a-f]{64}$/), confirmed: z.literal(true), lockThrough: z.literal(true).optional(), acknowledgeOwnerAttestedPeriods: z.literal(true).optional() })

export const POST = taxCloseRoute(async ({ userId, request, params }) => {
  if (process.env.TAX_CLOSE_FINAL_APPROVAL_ENABLED !== '1') throw new TaxCloseServiceError('Record not found.', 404)
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return badRequest('Expected a JSON preview approval.')
  }
  const input = Approval.safeParse(await readJsonBody(request))
  if (!input.success) return badRequest('Explicit confirmation of the reviewed preview is required.')
  const options = {
    ...(input.data.lockThrough ? { lockThrough: true } : {}),
    ...(input.data.acknowledgeOwnerAttestedPeriods ? { acknowledgeOwnerAttestedPeriods: true } : {}),
  }
  const frozen = Object.keys(options).length
    ? await approveFinalTaxClose(userId, params.closeId, input.data.previewHash, options)
    : await approveFinalTaxClose(userId, params.closeId, input.data.previewHash)
  const response = ok({ snapshotId: frozen.id, revision: frozen.revision, contentHash: frozen.contentHash,
    isDraft: frozen.isDraft, downloadPath: taxCloseExportPath(frozen.id) })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}, { attended: true })
