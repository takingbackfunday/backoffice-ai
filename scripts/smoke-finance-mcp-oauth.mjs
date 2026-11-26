import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

// Interactive production acceptance test. No client secret, token storage, or writes.
const resource = 'https://backoffice.cv/mcp'
const issuer = 'https://clerk.backoffice.cv'
const metadataUrl = 'https://backoffice.cv/.well-known/oauth-protected-resource/mcp'
const redirect = new URL('http://127.0.0.1:42819/callback')
const clientId = process.env.MCP_SMOKE_CLIENT_ID
const protocolVersion = '2025-11-25'

async function request(url, options = {}) {
  return fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15_000) })
}

async function json(url, options) {
  const response = await request(url, options)
  if (!response.ok) throw new Error(`${new URL(url).pathname} returned ${response.status}`)
  return parseJson(await response.text())
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('Server returned invalid JSON')
  }
}

function signIn(authorizationEndpoint, state) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Timed out waiting for Clerk sign-in')), 180_000)
    const server = createServer((req, res) => {
      const callback = new URL(req.url, redirect.origin)
      const valid = req.method === 'GET' && callback.pathname === redirect.pathname && callback.searchParams.get('state') === state
      const returnedIssuer = callback.searchParams.get('iss')
      if (!valid || (returnedIssuer && returnedIssuer !== issuer)) {
        res.writeHead(400).end('Unexpected OAuth callback.')
        return
      }
      const code = callback.searchParams.get('code')
      res.writeHead(code ? 200 : 400, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' })
        .end(code ? 'Sign-in received. Return to the terminal for test results.' : 'Clerk did not grant access.')
      finish(code ? null : new Error('Clerk did not return an authorization code'), code)
    })
    function finish(error, code) {
      clearTimeout(timeout)
      server.close()
      if (error) reject(error)
      else resolve(code)
    }
    server.once('error', finish)
    server.listen(Number(redirect.port), redirect.hostname, () => {
      console.log(`Open this URL, sign in to Clerk, and approve Finance read access:\n${authorizationEndpoint}`)
    })
  })
}

async function rpc(token, id, method, params) {
  const response = await request(resource, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json', 'MCP-Protocol-Version': protocolVersion },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  })
  assert.equal(response.status, 200, `${method} returned ${response.status}`)
  assert.equal(response.headers.get('mcp-session-id'), null, 'Expected a stateless MCP response')
  const text = await response.text()
  const data = text.split('\n').find(line => line.startsWith('data: '))
  const reply = parseJson(data?.slice(6) ?? text)
  assert(reply.id === id && reply.result && !reply.result.isError, `${method} did not return a successful MCP result`)
  if (method === 'tools/call') assert(Array.isArray(parseJson(reply.result.content[0].text).items), 'Expected a list of accounts')
}

async function main() {
  if (!clientId) throw new Error('Set MCP_SMOKE_CLIENT_ID to the public Clerk OAuth test client ID')
  const anonymous = await request(resource)
  assert.equal(anonymous.status, 401, 'Expected the deployed MCP endpoint to challenge anonymous requests')
  assert(anonymous.headers.get('www-authenticate')?.includes(`resource_metadata="${metadataUrl}"`), 'Unexpected MCP challenge')
  const metadata = await json(metadataUrl)
  assert(metadata.resource === resource && metadata.authorization_servers.includes(issuer), 'Unexpected MCP resource metadata')
  const discovery = await json(`${issuer}/.well-known/oauth-authorization-server`)
  assert.equal(discovery.issuer, issuer)
  const authorization = new URL(discovery.authorization_endpoint)
  assert.equal(authorization.origin, issuer)
  assert.equal(new URL(discovery.token_endpoint).origin, issuer)

  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  authorization.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect.href,
    resource, scope: 'finance:read', state, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString()
  const code = await signIn(authorization, state)
  const { access_token: token } = await json(discovery.token_endpoint, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code,
      redirect_uri: redirect.href, code_verifier: verifier, resource }),
  })
  assert(typeof token === 'string' && token.length > 0, 'Clerk did not return an access token')
  await rpc(token, 1, 'initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'backoffice-oauth-smoke', version: '1' } })
  const call = { name: 'list_accounts', arguments: { limit: 1 } }
  await rpc(token, 2, 'tools/call', call)
  await Promise.all([rpc(token, 3, 'tools/call', call), rpc(token, 4, 'tools/call', call)])
  console.log('PASS: Clerk sign-in and repeated/concurrent read-only MCP tool calls.')
}

// Do not emit fetched payloads, tokens or account data on failures.
main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
