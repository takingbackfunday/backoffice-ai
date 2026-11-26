# Backoffice Finance MCP

Backoffice exposes a remote Streamable HTTP MCP endpoint at `/mcp`. OpenCode and Claude Code discover named tools from that endpoint; there is no separate REST API or local MCP process to install. Tools operate on the signed-in user's Backoffice records.

## Available tools

| Area | Read | Create / edit |
| --- | --- | --- |
| Accounts | List accounts and available institutions | Create a bookkeeping account; rename an existing account |
| Transactions | List and filter by date, account, category, payee or description; summarize inflow, outflow and net by currency | Record or edit a manual transaction; change its category, payee, tags and notes |
| Categories and groups | List categories and category groups | Create and edit both |
| Payees | List payees | Create and edit payees and their default categories |

The transaction report uses inclusive UTC calendar dates, groups by currency without converting currencies, and includes transfers. It is not a profit, balance or net-worth report. Amounts are decimal strings (negative for expenses). Use list tools to resolve record IDs before writing. Omit a field to leave it unchanged; send `null` to clear an optional relationship or note.

This first release does **not** cover every Finance screen. Receipt workflows, categorization rules, import/export, live bank connections, dashboard/pivot parity, and deletes are not exposed. Property and Freelance tools are out of scope. Transactions tied to a workspace, invoice payment, invoice payment suggestion, or bill are excluded, and manual MCP entries do not trigger automatic invoice or receipt matching. The connector cannot initiate banking transfers or expose bank credentials.

## Enable the server (operator)

1. In the intended Clerk instance, add an MCP server under **Agents → MCP servers** with the exact public URL (for example, `https://backoffice.cv/mcp`). Use a development instance and `http://localhost:3000/mcp` for local testing. Ensure that Clerk issues OAuth tokens with an audience. Keep PKCE enabled.
2. Create the Clerk OAuth custom scopes `finance:read` and `finance:write`. Allow them for the intended OAuth clients and advertise them in Clerk. Set `finance:read` as the relevant default for dynamic clients. Use [CIMD](https://clerk.com/docs/guides/configure/auth-strategies/oauth/client-id-metadata-documents) where possible, or follow the client's instructions for a pre-registered OAuth application if needed. Do not enable public dynamic registration just to troubleshoot sign-in.
3. Set `MCP_RESOURCE_URL` on the Backoffice web server to the **same exact URL**, including `/mcp` and no trailing slash. Leave it unset to disable the connector. Existing Clerk credentials are reused; no database migration is needed.
4. Verify that an anonymous request to `/mcp` gets `401` with a `WWW-Authenticate` challenge (not a redirect), and that `/.well-known/oauth-protected-resource/mcp` advertises the expected resource and scopes. Then use a test account to connect from each client, list accounts, try a write with only read permission, approve write consent, and check that the test entry appears in the Backoffice UI.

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
