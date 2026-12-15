# Playwright smoke suite & Clerk test-auth fixture

Stage A M6 adds a 6-test Playwright smoke suite (`e2e/`). It is designed to run against a **dedicated Clerk test/development instance** and a **disposable test database** only. It refuses live/production Clerk keys and non-disposable database URLs.

## Prerequisites (owner-provisioned, never production)

1. A Clerk **test/development** application (separate from production) with two or three seeded users:
   - `E2E_OWNER_EMAIL` — owner user (no tenant role).
   - `E2E_TENANT_EMAIL` — user whose `publicMetadata` has `{ "role": "tenant", "tenantId": "<a Tenant.id owned by the owner in the test DB>" }`.
   - `E2E_FRESH_USER_EMAIL` — a third owner user with no preferences/categories (used for T30 setup).
2. A disposable Postgres database for the test app, e.g. local `backoffice_e2e_test` or an owner-approved staging test DB:
   - apply schema via `prisma migrate deploy` (or `db push` on a disposable DB) and `pnpm db:guards`.
   - seed the tenant row / any baseline fixture referenced by `tenantId`.
3. A running app instance pointed at that test database and Clerk test instance (local `pnpm dev` or staging), with `E2E_BASE_URL` set.

## Environment (`e2e/.env.local` or CI secrets; never commit)

```bash
E2E_BASE_URL=http://localhost:3000
E2E_CLERK_PUBLISHABLE_KEY=pk_test_...
E2E_CLERK_SECRET_KEY=sk_test_...
E2E_OWNER_EMAIL=owner+clerk_test@example.com
E2E_TENANT_EMAIL=tenant+clerk_test@example.com
E2E_FRESH_USER_EMAIL=fresh+clerk_test@example.com
E2E_DATABASE_URL=postgresql://.../backoffice_e2e_test
# E2E_ALLOW_REMOTE_TEST_DB=1  # only for an owner-approved staging test DB whose name ends _test/_e2e
```

The fixture uses `@clerk/testing/playwright`'s testing-token flow (`clerkSetup` +
`setupClerkTestingToken`) and writes per-role storage state to `e2e/.auth/{owner,tenant,fresh}.json`
(gitignored). The test-DB helper (`e2e/fixtures/test-db.ts`) seeds/reads rows for assertions
via SQL — tests do not call production write endpoints to arrange fixtures.

## Running

```bash
pnpm exec playwright install chromium
pnpm test:e2e
# or: pnpm exec playwright test --project=smoke
```

If the Clerk test instance is not provisioned locally/CI, the setup project fails with an
explicit message (no silent skip). Record the smoke gate as **blocked on owner test-instance
provisioning** until the above secrets/accounts exist; run locally/against staging then.

## Strictly local review E2E (Stage B M4/M5)

The review specs (`e2e/review-flow.spec.ts`, `e2e/review-mobile.spec.ts`) require a
pilot-enabled app server (`REVIEW_PILOT_ENABLED=1`) on a disposable loopback `_test`
database. They are skipped unless `E2E_REVIEW_ENABLED=1` is set for the runner.

- Set `E2E_DATABASE_URL` to the same explicit-port loopback `_test` Postgres used by
  the app; fixtures seed isolated rows via SQL (`seedReviewFixture`) and assert through
  read-only SQL. Never point this at a remote/shared database.
- Run the local app with `PRISMA_LOCAL_PG=1` so `src/lib/prisma.ts` uses `PrismaPg`
  instead of Neon WebSockets. The adapter refuses non-loopback or non-`_test` URLs.
- Keep `OPENROUTER_API_KEY=""` while running so the review flow proves deterministic
  behavior with no AI provider. The existing Clerk TEST-instance auth fixture is
  reused; pass test-instance keys and seeded `+clerk_test` owner/tenant/fresh emails —
  never production keys.
- Run: `E2E_REVIEW_ENABLED=1 E2E_BASE_URL=http://localhost:3000 ... pnpm test:e2e`.

## Covered smoke tests (T29, T13, T14, T01, dashboard, T30)

1. `T29` — unauthenticated `/transactions` → sign-in; tenant `/transactions` → `/portal`; tenant `POST /api/agent/omni` → JSON 403.
2. `T13` — chat overlay at 375×812, no horizontal clipping, close/reopen transcript persistence, Clear empties UI/turns.
3. `T14` — owner with AI settings explicitly off uploads an unfamiliar CSV; zero requests to `/api/llm/validate-mapping`; manual mapping remains available.
4. `T01` — assigning the seeded “Security deposit” credit on `/transactions` only updates the project; zero `InvoicePayment` rows.
5. Dashboard loads with zero browser console errors.
6. `T30` — fresh owner setup (property), second-device/context refresh keeps the type, category reset keeps the typed choice and re-seeds for it.

The CI workflow runs this only when test-instance secrets are configured; otherwise the gate is
tracked as pending owner provisioning rather than silently green.

## Local verification record (2026-12-14)

- Provisioned an isolated disposable Neon project (`backoffice-stage-a-e2e`, database
  `backoffice_e2e_test`) and three Clerk development-instance test users (owner,
  tenant with `publicMetadata.role='tenant'`, fresh owner) — no production data or keys.
- Applied tracked migrations and `pnpm db:guards` to the disposable database, ran the local
  app against it with Clerk testing tokens, and executed `pnpm test:e2e`: **7 passed**
  (auth setup + T29, T13, T14, T01, dashboard console errors, T30) in ~31s.
- Smoke testing surfaced a real auth gap: default Clerk session tokens omit `metadata`.
  `resolveIsTenantRole()` now falls back to Clerk Backend `publicMetadata` when the session
  token lacks a role claim, used by middleware, `authedRoute`, `taxCloseRoute` and raw-auth
  AI routes; unit tests cover the fallback.
