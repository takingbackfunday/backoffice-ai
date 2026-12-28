# Source statement roles — runbook

`docs/sql/source-statement-guard.sql` triggers stop accidental writes; the
roles below are the privilege boundary for enabled capture
(`SOURCE_STATEMENT_CHECK_ENABLED`, runtime gate `assertSourceCaptureRole` in
`src/lib/source-statements/role.ts`).

## Roles (pre-existing; the SQL file never creates/alters roles)

Provision two dedicated **LOGIN** roles by SQL through an authorized administrator.
Neon roles created through management interfaces may inherit `neon_superuser`;
verify actual memberships. Passwords belong only in the secret manager:

- `backoffice_app` — `CONNECT`, `USAGE` on `public`, `SELECT`+`INSERT` on
  `public."SourceStatementBatch"`/`"SourceStatementLine"` only.
- `backoffice_operator` — same `CONNECT`/`USAGE`, `SELECT` on both source
  tables, and `EXECUTE` on
  `public.backoffice_purge_source_statements_for_owner(text)` only.

Neither may be a superuser/`CREATEDB`/`CREATEROLE`/`REPLICATION`/
`BYPASSRLS`, own the database/`public`/source tables/guard or purge
functions, hold schema `CREATE`, column `UPDATE`, `TRIGGER` privilege, or be
a **member of any role** (`pg_auth_members.member` = the role). Reverse rows
(`roleid` = the role, e.g. a PostgreSQL 16+ creator membership) are not
checked. `docs/sql/source-statement-roles.sql` only revokes/grants the
objects above and aborts (transaction rollback) if a role is missing,
unsafe, a member, or owns a protected object — or if the tables are absent.

## Provision enabled capture

1. Pre-create both login roles as above, with no memberships.
2. Apply tracked migrations, then `pnpm db:guards`.
3. As the table owner (e.g. Neon `neondb_owner`; no superuser assumed) over
   a direct, non-pooled connection, apply `source-statement-roles.sql` as
   one script. It is a manual step — not part of migrations/`db:guards`.
4. Rehearse on an isolated Neon database with synthetic data, including the
   application baseline below. Use the production transport (pooled
   `DATABASE_URL`, PrismaNeon WebSocket adapter). Run `assertSourceCaptureRole`
   inside a transaction, test normal app flows including import, verify denied
   destructive access, and prove operator purge over a direct connection.
   Local PrismaPg tests cannot prove Neon pooling or application-wide grants.
5. At a separately approved cutover, switch runtime `DATABASE_URL` only. Keep
   migration credentials out of the runtime and operator credentials out of
   both. Recheck the pooled login before any enablement. Leave capture off
   until rollout approval. If verification fails, stop capture first; retain
   the tables and guards, fix grants, then recheck. Never use owner credentials
   as a fallback for capture.

Check each Neon branch separately. Roles are cluster-global on local PostgreSQL;
use a fresh disposable cluster for local tests.

## Verify (read-only)

As `backoffice_app`: `session_user` and `current_user` both
`backoffice_app`; `has_table_privilege` gives `SELECT`/`INSERT` true and
`UPDATE`/`DELETE`/`TRUNCATE`/`TRIGGER`/`REFERENCES` false on both source
tables; purge `EXECUTE` false; schema `CREATE` false; no column `UPDATE`
(`has_column_privilege` per column); membership count with
`WHERE member = (SELECT oid FROM pg_roles WHERE rolname = 'backoffice_app')`
is 0; tables/schema/functions owned by the migration owner, never a
`backoffice_*` role. Check that all seven triggers have the expected event,
function, owner and enabled state. The purge must be `SECURITY DEFINER` and
the helper and guard functions invoker-rights, all with `search_path = public,
pg_temp`. Only the operator and trusted function owner have purge grants.
Review who can assume those roles. A privileged administrator remains trusted.
This protects retained evidence from destructive application writes; an
authorized inserter cannot attest that an uploaded file is authentic.

## Application baseline grants (separate, per-object)

The app still needs its pre-existing per-table grants on the ledger tables
it uses plus `USAGE`/`SELECT` on their sequences. Grant those object by
object in the same operator step — never `GRANT ALL ON ALL TABLES` — and
keep the source tables at exactly `SELECT, INSERT` with no purge `EXECUTE`
for the app. Any baseline, `PUBLIC`, default-privilege or membership grant
that widens this fails the runtime gate closed. Ownership transfers are a
separate approved change; the SQL file never moves ownership.

## Local verification

Use a fresh disposable PostgreSQL 16+ cluster, migrations and `pnpm db:guards`.
Set `SOURCE_STATEMENTS_TEST_DATABASE_URL` to its admin URL on loopback with
an explicit port, database ending `_test` and no URL options. Run
`pnpm test:source-statements-postgres`. The serial role and import suites
refuse existing logins, create temporary ones and remove them after testing.
The routes use the actual restricted login; fixture setup uses the local admin.
