# Backoffice Finance MCP

Backoffice exposes a remote Streamable HTTP MCP endpoint at `/mcp`. OpenCode and Claude Code discover named tools from that endpoint; there is no separate REST API or local MCP process to install. Tools operate on the signed-in user's Backoffice records.

## Available tools

| Area | Read | Create / edit |
| --- | --- | --- |
| Accounts | List accounts and available institutions | Create a bookkeeping account; rename an existing account |
| Transactions | List and filter by date, account, category, payee, project or description; summarize inflow, outflow and net by currency, optionally filtered by project | Record or edit a manual transaction; change its category, payee, tags and notes |
| Categories and groups | List categories and category groups | Create and edit both |
| Payees | List payees | Create and edit payees and their default categories |

The transaction report uses inclusive UTC calendar dates, groups by currency without converting currencies, and includes transfers. It is not a profit, balance or net-worth report. Amounts are decimal strings (negative for expenses). Use list tools to resolve record IDs before writing. Omit a field to leave it unchanged; send `null` to clear an optional relationship or note.

Both `list_transactions` and `summarize_transactions` accept `projectId`: pass a project ID to select that project, pass `null` to select only transactions with no project, or omit it to include both. Individual transaction responses (list, create and update) include `projectId` and `projectName`, both `null` when no owned project is linked. Summaries still return currency totals, not individual transactions or a per-project breakdown. The MCP cannot assign or change a transaction's project.

This first release does **not** cover every Finance screen. Receipt workflows, categorization rules, import/export, live bank connections, dashboard/pivot parity, and deletes are not exposed. Property and Freelance tools are out of scope. Transaction reports include transactions linked to a project (workspace); transactions tied to an invoice payment, invoice payment suggestion, or bill remain excluded, and manual MCP entries do not trigger automatic invoice or receipt matching. The connector cannot initiate banking transfers or expose bank credentials.

## Enable the server (operator)

1. In the intended Clerk instance, add an MCP server under **Agents → MCP servers** with the exact public URL (for example, `https://backoffice.cv/mcp`). Use a development instance and `http://localhost:3000/mcp` for local testing. Ensure that Clerk issues OAuth tokens with an audience. Keep PKCE enabled.
2. Create the Clerk OAuth custom scopes `finance:read` and `finance:write`. Allow them for the intended OAuth clients and advertise them in Clerk. Set `finance:read` as the relevant default for dynamic clients. Use [CIMD](https://clerk.com/docs/guides/configure/auth-strategies/oauth/client-id-metadata-documents) where possible, or follow the client's instructions for a pre-registered OAuth application if needed. Do not enable public dynamic registration just to troubleshoot sign-in.
3. Fly.io sets `MCP_RESOURCE_URL=https://backoffice.cv/mcp` in `fly.toml` when deployed. For other environments, set `MCP_RESOURCE_URL` to the **same exact URL** registered for that environment, including `/mcp` and no trailing slash. Leave it unset to disable the connector. The issuer is derived from the existing Clerk publishable key; the production connector requires `https://clerk.backoffice.cv`. The existing Clerk server secret stays on the server. No database migration is needed.
4. Verify that an anonymous request to `/mcp` gets `401` with a `WWW-Authenticate` challenge (not a redirect), and that `/.well-known/oauth-protected-resource/mcp` advertises the expected resource and scopes. Then use a test account to connect from each client, list accounts, try a write with only read permission, approve write consent, and check that the test entry appears in the Backoffice UI.

### OAuth verification tests

Run `pnpm test src/lib/mcp/finance.test.ts` for metadata, Clerk SDK verification of signed test JWTs, opaque-token checks, rejected credentials, and concurrent user isolation. The HTTP handler uses the installed MCP SDK's per-request stateless lifecycle.

To exercise **real Clerk browser sign-in** without a model client, register a public OAuth test client in production Clerk with **Require PKCE**, scope `finance:read`, and redirect URI `http://127.0.0.1:42819/callback`. Once the endpoint is deployed, run `MCP_SMOKE_CLIENT_ID=<public-client-id> node scripts/smoke-finance-mcp-oauth.mjs` and open its consent link. It verifies discovery and calls `list_accounts` sequentially and concurrently. It does not save tokens, print account data, or modify records.

## Connect a client

Replace the example URL with the deployment's configured URL.

**OpenCode V2**

```sh
opencode mcp add backoffice --url https://backoffice.cv/mcp
opencode mcp list
```

Open `/mcps` in OpenCode and sign in. If the client doesn't offer additional consent when you try a write, request both scopes up front using `oauth.scope: "finance:read finance:write"` in the `mcp.servers.backoffice` settings and reconnect. Do not add the write scope to a connection that only needs reads.

**Claude Code**

```sh
claude mcp add --transport http backoffice https://backoffice.cv/mcp
claude mcp list
```

Open `/mcp` in Claude Code to sign in. If a write requires additional permissions, return to `/mcp` to grant them. Review the exact record and proposed changes before approving an agent write. The coding client and its model provider may receive tool results; only connect clients you trust with your financial data.

Example prompts:

- “List my Backoffice accounts and show November inflows and outflows by currency.”
- “Find transactions with ‘coffee’ in the description last month. Show me the IDs and proposed category changes before editing anything.”
