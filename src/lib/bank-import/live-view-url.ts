export function embeddableLiveViewUrl(raw: string): string | null {
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password) return null
  const standalone = url.origin === 'https://live.browser-use.com' && url.pathname === '/'
  const dashboard = ['https://cloud.browser-use.com', 'https://cloud.eu.browser-use.com'].includes(url.origin)
    && url.pathname === '/live'
  if (!standalone && !dashboard) return null

  // Browser Use moved the signed connection from ?wss= to #wss=. Inspect
  // both without moving fragment credentials into the viewer's HTTP request.
  const fragment = new URLSearchParams(url.hash.slice(1))
  const connections = [...url.searchParams.getAll('wss'), ...fragment.getAll('wss')]
  if (connections.length !== 1) return null
  const [endpoint] = connections
  if (!/^(wss|https):\/\/[^/]/i.test(endpoint) || /[\s\\#]/.test(endpoint)) return null
  let connection: URL
  try { connection = new URL(endpoint) } catch { return null }
  if (connection.username || connection.password) return null

  // Dashboard framing policy varies by region. Only change the viewer shell;
  // preserve the original parameter encoding, options and browser endpoint.
  url.hostname = 'live.browser-use.com'
  url.pathname = '/'
  return url.toString()
}
