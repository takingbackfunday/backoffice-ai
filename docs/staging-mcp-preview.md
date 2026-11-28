# Disposable staging preview for MCP reads

**Purpose:** verify live OAuth discovery, tool registration, read-only annotations, and real-DB row shaping for the opt-in obligations reads **without touching production data, production Clerk settings, or the production Fly app**.

This is an operator runbook. It authorizes nothing by itself. Never commit secrets, paste them into chat/tickets, or point the preview at the production database or production Clerk instance.

## What you need

- A Fly.io account with permission to create a disposable app, logged in with `flyctl auth login`.
- A disposable Neon branch (or a new Neon project) for synthetic data. The app uses the Neon serverless adapter, so a local Postgres is not a drop-in for `pnpm dev`.
- A **Clerk development instance** (not the production instance) with:
  - `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (`pk_test_...`)
  - `CLERK_SECRET_KEY` (`sk_test_...`)
  - an MCP server entry for the staging URL, the `finance:read` scope, PKCE, and the MCP client's redirect URI registered on that **development** instance.

## 1. Prepare the database

Create a Neon branch and copy both connection strings:

- `DATABASE_URL`: pooled connection string (runtime).
- `DIRECT_URL`: direct, non-pooled connection string (schema apply).

Apply the schema to the disposable branch only:

```sh
DIRECT_URL='<neon-direct-url>' pnpm prisma db push
```

Do not run this against production. The app does not need a migration file for this slice; it reads existing tables.

Seed only synthetic records. Create a test owner account, one project, an invoice with line items/payments, a bill with a work order/vendor, and a receipt. Do not copy production rows.

## 2. Create the disposable app

```sh
flyctl apps create backoffice-ai-staging
```

If that name is taken, change `app` and `MCP_RESOURCE_URL` in `fly.staging.toml` consistently. The resource URL must be exactly `https://<app>.fly.dev/mcp`.

## 3. Set secrets on the staging app

Use the Fly secret prompt or an import file; do not put values in a commit or chat.

```sh
flyctl secrets set -a backoffice-ai-staging \
  DATABASE_URL='<neon-pooled-url>' \
  DIRECT_URL='<neon-direct-url>' \
  CLERK_SECRET_KEY='<sk_test_...>'
```

Optional but recommended for a non-production app:

```sh
flyctl secrets set -a backoffice-ai-staging ENCRYPTION_SECRET="$(openssl rand -hex 32)"
```

## 4. Deploy with the Clerk dev publishable key

The publishable key is baked into the client bundle at build time, so pass it as a build arg:

```sh
flyctl deploy -c fly.staging.toml \
  --build-arg NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY='<pk_test_...>'
```

The config sets `MCP_RESOURCE_URL=https://backoffice-ai-staging.fly.dev/mcp`. Confirm the app is healthy:

```sh
curl -fsS https://backoffice-ai-staging.fly.dev/api/health
```

## 5. Enable the four reads

```sh
flyctl secrets set -a backoffice-ai-staging MCP_OBLIGATIONS_READS_ENABLED=1
```

The flag is read per request, so no rebuild is needed. Wait for the machine to restart.

## 6. Verification battery

Discovery:

```sh
curl -fsS https://backoffice-ai-staging.fly.dev/.well-known/oauth-protected-resource/mcp
curl -fsS https://backoffice-ai-staging.fly.dev/.well-known/oauth-authorization-server
```

Connect a test client to `https://backoffice-ai-staging.fly.dev/mcp` and complete OAuth as the test owner. Then check:

- **Catalog:** 22 existing tools + 4 new = **26** with C2 off. If `MCP_FINANCE_CHANGE_SETS_ENABLED=1` is also set, 28.
- **Annotations:** `list_invoices`, `list_bills`, `list_work_orders`, `list_receipts` return `readOnlyHint: true` and `destructiveHint: false`.
- **No write consent:** calling them must not trigger a `finance:write` challenge.
- **Flag off:** unset the flag, wait for restart, and confirm the four names are absent and the catalog is back to 22.
- **Tenant denial:** sign in with a development user whose `publicMetadata.role` is `tenant`; each of the four calls returns `Finance access denied.`
- **Row shaping:** the synthetic invoice shows the same `total`/`paid`/`outstanding` as the app screen; a `VOID` invoice shows `outstanding: "0.00"` and `overdue: false`; a bill shows `currency: null`, `currencyKnown: false`, and the warning; a receipt shows `ocrPresent` as a boolean and no OCR text.
- **Filter safety:** a foreign `projectId`, `vendorId`, or `workOrderId` returns `Record not found.` A reversed or >366-day range is rejected.

## 7. Tear down

```sh
flyctl apps destroy backoffice-ai-staging
```

Delete the Neon branch and the Clerk development instance (or its test users and OAuth client). The preview must not be left running with a flag on.

## Local alternative

If Fly provisioning is not available, run the app locally against the disposable Neon branch and a Clerk development instance:

```sh
export DATABASE_URL='<neon-pooled-url>'
export DIRECT_URL='<neon-direct-url>'
export NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY='pk_test_...'
export CLERK_SECRET_KEY='sk_test_...'
export NEXT_PUBLIC_APP_URL='http://localhost:3000'
export MCP_RESOURCE_URL='http://localhost:3000/mcp'
export MCP_OBLIGATIONS_READS_ENABLED=1
pnpm dev
```

Loopback HTTP is explicitly allowed by `financeMcpResourceUrl()`. Point the MCP client at `http://localhost:3000/mcp` and use the same verification checks.

## Do not

- Reuse the production Clerk instance or its publishable key.
- Point `DATABASE_URL` at the production Neon database.
- Copy production invoices, bills, receipts, or OCR text into the preview.
- Leave the preview app or the flag running after the check.
