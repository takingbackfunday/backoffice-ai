import { auth } from '@clerk/nextjs/server'
import { badRequest, notFound, ok, serverError, unauthorized } from '@/lib/api-response'
import { attributionPreviewInput } from '@/lib/attribution/contracts'
import { AttributionPreviewError, previewPropertyAttribution } from '@/lib/attribution/service'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'

export async function POST(request: Request) {
  if (!closeVelocityEnabled()) return notFound()
  const { userId } = await auth({ acceptsToken: 'session_token' })
  if (!userId) return unauthorized()
  const input = attributionPreviewInput.safeParse(await request.json().catch(() => null))
  if (!input.success) return badRequest('Provide a year from 2000 through 2100, an optional limit from 1 through 200 and an optional offset from 0 through 20,000.')
  try {
    const preview = await previewPropertyAttribution(userId, input.data)
    const response = ok({
      ...preview,
      suggestions: preview.suggestions.map(s => ({ ...s, targetProjectId: s.targetWorkspaceId })),
    })
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  } catch (error) {
    if (error instanceof AttributionPreviewError) return badRequest(error.message)
    return serverError()
  }
}
