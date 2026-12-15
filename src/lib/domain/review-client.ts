import type { z } from 'zod'

export async function reviewRequest<T>(url: string, schema: z.ZodType<T>, body?: object, method = body ? 'POST' : 'GET'): Promise<T> {
  const res = await fetch(url, {
    method, cache: 'no-store', signal: AbortSignal.timeout(45000),
    ...(body && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })
  const json = await res.json()
  if (!res.ok) throw new Error(json.error || 'Unable to load records. Refresh and retry.')
  return schema.parse(json.data)
}

export const reviewError = (error: unknown) => error instanceof Error ? error.message : 'Refresh and retry.'
