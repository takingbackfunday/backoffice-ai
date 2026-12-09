import { headers } from 'next/headers'
import { Webhook } from 'svix'
import { enqueueJob } from '@/lib/background-jobs'
import { inboundReceiptsEnabled } from '@/lib/inbound-receipts/config'
import { parseResendWebhook } from '@/lib/inbound-receipts/routing'
import { recordInboundEmail } from '@/lib/inbound-receipts/service'

/**
 * Resend receiving webhook (SDD §3.12): Svix-verified, metadata-only.
 * Records an InboundEmail (deduped by provider id) and enqueues processing;
 * nothing here touches the ledger. Unknown aliases are acknowledged without
 * recording so misrouted mail does not retry forever.
 */
export async function POST(req: Request) {
  if (!inboundReceiptsEnabled()) {
    return new Response('Inbound receipts are disabled', { status: 503 })
  }

  const secret = process.env.RESEND_INBOUND_WEBHOOK_SECRET
  if (!secret) {
    return new Response('Webhook secret not configured', { status: 500 })
  }

  const headersList = await headers()
  const svixId = headersList.get('svix-id')
  const svixTimestamp = headersList.get('svix-timestamp')
  const svixSignature = headersList.get('svix-signature')
  if (!svixId || !svixTimestamp || !svixSignature) {
    return new Response('Missing svix headers', { status: 401 })
  }

  const payload = await req.text()
  const wh = new Webhook(secret)
  let event: unknown
  try {
    event = wh.verify(payload, {
      'svix-id': svixId,
      'svix-timestamp': svixTimestamp,
      'svix-signature': svixSignature,
    })
  } catch {
    return new Response('Invalid webhook signature', { status: 401 })
  }

  const normalized = parseResendWebhook(event)
  if (!normalized) {
    return Response.json({ ignored: 'unparseable-payload' }, { status: 200 })
  }

  try {
    const result = await recordInboundEmail(normalized)
    if (!result.routed || !result.inboundEmail) {
      return Response.json({ ignored: 'unknown-alias' }, { status: 200 })
    }
    if (!result.duplicate && result.inboundEmail.status === 'RECEIVED') {
      await enqueueJob('inbound-receipt', result.inboundEmail.userId, {
        userId: result.inboundEmail.userId,
        inboundEmailId: result.inboundEmail.id,
      })
    }
    return Response.json({ ok: true, duplicate: result.duplicate }, { status: 200 })
  } catch (err) {
    console.error('[inbound-receipt webhook]', err instanceof Error ? err.message : String(err))
    return new Response('Failed to record inbound email', { status: 500 })
  }
}
