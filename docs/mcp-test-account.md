# Disposable MCP test account

Use this when you need **live** positive-path data for the obligations and Studio MCP tools. It never touches production: the seed command only accepts a loopback PostgreSQL URL whose database name ends in `_test`.

## Guardrails

- Do not point this at `DATABASE_URL` or any hosted database.
- Use a disposable database you can drop, e.g. `backoffice_mcp_test`.
- The script adds a new random tenant pair on every run; it does not update existing rows.
- No Clerk user is created. To see the rows through the MCP, set the owner ID to the Clerk `userId` of the account you sign in with.

## Run

```sh
# 1. Create an empty disposable database, then apply the schema.
export DIRECT_URL='postgresql://user@127.0.0.1:5432/backoffice_mcp_test'
pnpm prisma db push

# 2. Seed two tenants. MCP_TEST_OWNER_USER_ID is optional but needed for a live MCP login.
MCP_SEED_DATABASE_URL="$DIRECT_URL" \
MCP_TEST_OWNER_USER_ID='user_your_clerk_id' \
MCP_TEST_FOREIGN_USER_ID='user_second_tenant' \
pnpm seed:mcp-test

# 3. Run the app against the same disposable database with the opt-in tools on.
DIRECT_URL="$DIRECT_URL" DATABASE_URL="$DIRECT_URL" \
MCP_RESOURCE_URL='http://127.0.0.1:3000/mcp' \
MCP_OBLIGATIONS_READS_ENABLED=1 MCP_STUDIO_READS_ENABLED=1 \
pnpm dev
```

The seed prints the created account, project, invoice, bill, work-order, job and quote IDs. It creates:

- One owned checking account and transaction, one foreign checking account and transaction.
- Owned client and property workspaces; owned invoice (with payment), lease invoice, work order, bill and receipt.
- Owned job, two time entries and a quote with a section and line item.
- A foreign job, time entry and quote that every list must exclude.

Assert at minimum:

- `list_invoices` shows both owned invoices and no foreign party/project.
- `list_bills` shows the owned bill only and redacts a foreign linked transaction.
- `list_receipts` shows `ocrPresent: true` but never the OCR text.
- `list_jobs`/`get_job` show the owned job only; `get_job` includes the description.
- `list_time_entries` keeps the owned rows and redacts any foreign job link.
- `list_quotes`/`get_quote` expose client totals and line items, never `totalCost`, `costRate`, `marginPercent`, `internalNotes` or `riskLevel`.
- A second Clerk login that is not the owner sees none of these rows.

Drop the database when finished. The seed does not delete rows and does not run against a non-`_test` database.
