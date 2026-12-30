# Source statement roles — runbook

`docs/sql/source-statement-guard.sql` triggers stop accidental writes; the
roles below are the privilege boundary for enabled capture
(`SOURCE_STATEMENT_CHECK_ENABLED`, runtime gate `assertSourceCaptureRole` in
`src/lib/source-statements/role.ts`).

## Bank-to-Books stop rules

The procedures below describe prerequisites, not a request to repeat a cutover.
See the [dated rollout and outstanding checks](bank-to-books/STATUS.md#recorded-rollout):
storage, grant provisioning, switching each runtime and enabling capture are distinct events.
Reconfirm the target and recovery path under fresh authority. Never return a worker to
the retired pre-cutover image or assume a prior image restores access.

- For storage or grant changes use fresh disposable PostgreSQL **16 and 17** with
  synthetic data only. No production-derived fixtures or production `db push`.
  Use [tracked Prisma migrations](migrations.md): `pnpm db:migrate:deploy` then
  `pnpm db:guards` through the real runner. Require literal **`synced grants`**;
  a successful skip fails this gate. A failed guard transaction does not undo migrations.
- Maintain one explicit [baseline access policy](sql/app-baseline-grants.sql).
  CI must reject unclassified public relations **and sequences**. Check effective
  grants and denied operations, not just role names or a successful import.
  Include table, column, sequence and function rights, PUBLIC/default grants,
  memberships in both directions, ownership, definer rights, triggers and PG17
  `MAINTAIN`. Inject drift and guard failure, prove rollback, reapply and retest.
- Verify the source tables remain immutable to the app and owner erasure is isolated.
  Rehearse pooled runtime and direct operator access on an approved synthetic target.
  Stop before switching writers if any checks or recovery paths are missing.
  Production migration, grants, runtime changes, deploys and flags need separate approval.
- The current two-role rehearsal does not prove worker isolation for native feeds.
  The [Port §§3.3 and 5](proposals/sdd-bank-connections-actual-port.md) requires
  restricted worker tests for storage packages and a separately approved worker
  login before production provider access. Do not infer this from the CSV cutover.

## Roles (pre-existing; the SQL file never creates/alters roles)

Provision two dedicated **LOGIN** roles by SQL through an authorized administrator.
Neon roles created through management interfaces may inherit `neon_superuser`;
verify actual memberships. Passwords belong only in the secret manager:

- `backoffice_app` — `CONNECT`, `USAGE` on `public`, `SELECT`+`INSERT` on
  `public."SourceStatementBatch"`/`"SourceStatementLine"` only (plus ledger
  baseline grants synced by `docs/sql/app-baseline-grants.sql`).
- `backoffice_operator` — same `CONNECT`/`USAGE`, `SELECT` on both source
  tables, `SELECT (id, "userId")` only on `public."Account"` for owner counts, and
  `EXECUTE` on `public.backoffice_purge_source_statements_for_owner(text)` only.

Neither may be a superuser/`CREATEDB`/`CREATEROLE`/`REPLICATION`/
`BYPASSRLS`, own the database, `public` or its relations/functions, hold
database or public schema `CREATE`, modify existing evidence, or be
a **member of any role** (`pg_auth_members.member` = the role). Reverse rows
(`roleid` = the role, e.g. a PostgreSQL 16+ creator membership) describe
who holds the role. Review who can administer, inherit or assume
either role; accept only trusted administration. Review role settings and
default privileges before cutover. No blanket future grants.

## Rehearse first, then repeat only on an approved target

1. Use a fresh empty synthetic Neon project, never a production copy or a
   target with exposed credentials. Disable jobs and external integrations.
   Check project, branch and database independently for direct and pooled
   endpoints. Provision via SQL as `neondb_owner`: check `createrole_self_grant`
   is empty, create both as `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
   NOREPLICATION NOBYPASSRLS`, securely provision distinct passwords, then
   enable `LOGIN`. Never put credentials in SQL history, arguments, output or
   files. Review memberships in both directions.
2. Apply tracked migrations (`pnpm db:migrate:deploy`), then `pnpm db:guards`
   with the **direct** migration connection. Drain writers first: the runner
   rebuilds `LedgerLine` and triggers, with a five-second lock timeout. Both
   roles and both evidence tables must exist for `source-statement-roles.sql`
   (role checks and evidence) **then** `app-baseline-grants.sql` (below).
   Require **synced grants**. Zero roles or both roles without either table
   logs a skip; one role or one table fails. A failure rolls back the entire
   guard run, **not** earlier migrations or pre-existing excessive access.
   Stop, isolate unsafe logins, resolve the cause and rerun before switching.
3. Use pooled `PrismaNeon` WebSocket transactions as the app, direct as
   operator. Verify below. On synthetic data only, test CSV preview/commit
   with checks off and on, denied writes, ledger locks, pivot, worker event
   insertion and owner A purge with B intact. Reapply guards and repeat.
   Rehearse switching both runtimes back and verifying access again.

Check each Neon branch separately. Roles are cluster-global on local PostgreSQL;
use a fresh disposable cluster for local tests.

## Verify (read-only)

As `backoffice_app`: `session_user` and `current_user` both
`backoffice_app`; `has_table_privilege` gives `SELECT`/`INSERT` true and
`UPDATE`/`DELETE`/`TRUNCATE`/`TRIGGER`/`REFERENCES` false on both source
tables; purge `EXECUTE` false; schema `CREATE` false; no column `UPDATE`
(`has_column_privilege` per column); membership count with
`WHERE member = (SELECT oid FROM pg_roles WHERE rolname = 'backoffice_app')`
is 0; tables/functions owned by the migration owner and schema owned by
`pg_database_owner` or the trusted owner. Check that all seven triggers have the expected event,
function, owner and enabled state. The purge must be `SECURITY DEFINER` and
the helper and guard functions invoker-rights, all with `search_path = public,
pg_temp`. Only the operator and trusted function owner have purge grants.
Review who can assume those roles. A privileged administrator remains trusted.
This protects retained evidence from destructive application writes; an
authorized inserter cannot attest that an uploaded file is authentic.

## Application baseline (automated via `pnpm db:guards`)

The runner resets both logins' direct relation grants and checks for residual
effective access (including individual columns) before regranting. Investigate
shared grants separately. The sync rejects default table/sequence grants to
either login or `PUBLIC` and any other executable `SECURITY DEFINER` routine
in `public` available to those logins. The runtime capture gate checks the
evidence boundary, not the entire baseline.

| Public object | App | Operator |
|---|---|---|
| Both source tables | SELECT, INSERT | SELECT |
| `Account` | SELECT, INSERT, UPDATE, DELETE | SELECT only `id`, `userId` |
| Other approved writable tables, including `BankImportPlaybook` | SELECT, INSERT, UPDATE, DELETE | None |
| Legacy `BankPlaybook`, `EncryptedCredential`, `SyncJob` | SELECT only `accountId` for deletion checks | None |
| `TenantFile`, `LedgerLine` | SELECT | None |
| `BankImportEvent.id` sequence | USAGE | None |
| `_prisma_migrations` | None | None |

Check `has_column_privilege` as well as `has_table_privilege` and
`has_sequence_privilege` against this policy. Table grants describe direct
access, not foreign-key cascades. A new public relation must be classified in
`app-baseline-grants.sql`; the migration rehearsal names unclassified objects.
Do not run the baseline independently.

## Production cutover and rollback — separate approvals

**Procedure for a newly authorized transition only.** The [28 Dec cutover record](bank-to-books/STATUS.md#recorded-rollout)
reports later global enablement. Do not re-run setup or disable a live check to match
these initial conditions. Confirm actual state and obtain approval for each transition.

- For an initial cutover with `SOURCE_STATEMENT_CHECK_ENABLED` off, leave it off. Before provisioning, verify the
  rehearsal, independently available migration access, prior image IDs and
  recoverable prior pooled secrets in the secret manager (Fly digests cannot
  restore them). Confirm neither image contains credential-bearing scripts;
  build exclusions do not remove files from existing images. Resolve any
  exposure separately before treating the role boundary as effective.
- After approved Neon provisioning and verification, drain imports, sessions
  and background work. Get separate approval per app for secret changes and
  restarts/deploys. Switch `backoffice-ai-worker` and `backoffice-ai` one at a
  time to pooled `backoffice_app`; remove the web `DIRECT_URL` secret. Neither
  app gets migration or operator credentials. A worker boot can claim jobs;
  do not wake it as a passive test.
- Before resuming, check each actual runtime's pooled identity and target,
  `assertSourceCaptureRole` inside a read-only transaction, and a harmless
  table/view read. Report booleans only. HTTP health checks do not query
  Postgres. Check all machines, including replacements.
- On failure, halt rollout and keep writers drained. If capture was enabled,
  obtain approval to disable it first. Prefer correcting grants under approval.
  Otherwise restore each affected app's previously verified pooled secret
  under explicit approval, restart and recheck the prior login and reads.
  Image rollback alone does not restore a secret. Never restore an exposed
  credential or use owner credentials for enabled capture. Retain evidence,
  guards and erasure access; do not undo migrations. After an approved disable,
  keep capture off pending a separate rollout decision (the switch is global).

For approved owner erasure of captured source evidence, see [the evidence purge runbook](source-statement-evidence-purge.md).

## Local verification

Use a fresh disposable PostgreSQL 16+ cluster, migrations and `pnpm db:guards`.
Set `SOURCE_STATEMENTS_TEST_DATABASE_URL` to its admin URL on loopback with
an explicit port, database ending `_test` and no URL options. Run
`pnpm test:source-statements-postgres`. The serial role and import suites
refuse existing logins, create temporary ones and remove them after testing.
The routes use the actual restricted login; fixture setup uses the local admin.
The suite invokes the real runner for fresh and over-granted roles, repeated
application, skips and failures. These local PrismaPg tests do not prove pooling.
