export function resolveAppOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_APP_URL || process.env.MCP_RESOURCE_URL || ''
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null
  } catch {
    return null
  }
}

export function withAppUrl(relativePath: string): string | undefined {
  const origin = resolveAppOrigin()
  return origin && relativePath.startsWith('/') ? `${origin}${relativePath}` : undefined
}
