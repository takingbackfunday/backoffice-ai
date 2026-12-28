import { expect, it } from 'vitest'
import { adminPg, appDb, operatorDb, runGuards } from './fixture-postgres'
import { assertSourceCaptureRole } from './role'

async function viewId() {
  return (await adminPg.query(`SELECT 'public."LedgerLine"'::regclass::oid AS id`)).rows[0].id
}

async function verifyAccess() {
  await appDb.$transaction(tx => assertSourceCaptureRole(tx))
  await appDb.$queryRaw`SELECT "amountCents" FROM "LedgerLine" LIMIT 0`
  await appDb.tenantFile.findMany({ take: 1 })
  await expect(appDb.$executeRaw`DELETE FROM "TenantFile" WHERE false`).rejects.toThrow(/permission denied/)
  await expect(appDb.$executeRaw`UPDATE "BankPlaybook" SET steps = steps WHERE false`).rejects.toThrow(/permission denied/)
  await expect(appDb.$executeRaw`INSERT INTO "SyncJob" DEFAULT VALUES`).rejects.toThrow(/permission denied/)
  await expect(appDb.$queryRaw`SELECT ciphertext FROM "EncryptedCredential"`).rejects.toThrow(/permission denied/)
  await expect(operatorDb.$queryRaw`SELECT name FROM "Account"`).rejects.toThrow(/permission denied/)
  await expect(operatorDb.$queryRaw`SELECT id FROM "Transaction"`).rejects.toThrow(/permission denied/)
  await operatorDb.$queryRaw`SELECT id, "userId" FROM "Account" LIMIT 0`

  const { rows } = await adminPg.query(`
    SELECT c.relname, r.rolname, a.attname FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN pg_roles r
    WHERE c.relnamespace = 'public'::regnamespace
      AND c.relname IN ('EncryptedCredential','SyncJob','BankPlaybook','TenantFile','LedgerLine','_prisma_migrations')
      AND r.rolname IN ('backoffice_app','backoffice_operator')
      AND (has_table_privilege(r.oid, c.oid, 'DELETE, TRUNCATE, TRIGGER')
        OR has_column_privilege(r.oid, c.oid, a.attnum, 'INSERT, UPDATE, REFERENCES, SELECT WITH GRANT OPTION')
        OR has_column_privilege(r.oid, c.oid, a.attnum, 'SELECT') IS DISTINCT FROM
          (r.rolname = 'backoffice_app' AND (c.relname IN ('TenantFile','LedgerLine')
            OR (c.relname <> '_prisma_migrations' AND a.attname = 'accountId'))))`)
  expect(rows).toEqual([])
  const seq = await adminPg.query(`
    SELECT has_sequence_privilege('backoffice_app', '"BankImportEvent_id_seq"', 'USAGE') AS usable,
      has_sequence_privilege('backoffice_app', '"BankImportEvent_id_seq"', 'UPDATE, SELECT') AS excess,
      has_sequence_privilege('backoffice_operator', '"BankImportEvent_id_seq"', 'SELECT, UPDATE, USAGE') AS operator`)
  expect(seq.rows[0]).toEqual({ usable: true, excess: false, operator: false })
}

it('converges from fresh and over-granted logins, including column ACLs, across repeated view rebuilds', async () => {
  await verifyAccess()
  await adminPg.query(`
    GRANT ALL ON "EncryptedCredential", "BankPlaybook", "SyncJob", "TenantFile", "_prisma_migrations"
      TO backoffice_app, backoffice_operator;
    GRANT SELECT (ciphertext), UPDATE (iv) ON "EncryptedCredential" TO backoffice_app WITH GRANT OPTION;
    GRANT SELECT (name), UPDATE (name) ON "Account" TO backoffice_operator;
    GRANT ALL ON "Transaction" TO backoffice_operator;
    GRANT ALL ON SEQUENCE "BankImportEvent_id_seq" TO backoffice_app, backoffice_operator;
    GRANT UPDATE (currency) ON "SourceStatementBatch" TO backoffice_app`)
  await appDb.$queryRaw`SELECT ciphertext FROM "EncryptedCredential" LIMIT 0`
  await operatorDb.$queryRaw`SELECT name FROM "Account" LIMIT 0`
  for (let i = 0; i < 2; i++) {
    const old = await viewId()
    expect(runGuards()).toContain('synced grants')
    expect(await viewId()).not.toBe(old)
    await verifyAccess()
  }
})

it.each([
  ['ALTER ROLE backoffice_app CREATEDB', 'ALTER ROLE backoffice_app NOCREATEDB', /missing or unsafe/],
  ['GRANT backoffice_operator TO backoffice_app', 'REVOKE backoffice_operator FROM backoffice_app', /missing or unsafe/],
  ['GRANT SELECT (ciphertext) ON "EncryptedCredential" TO PUBLIC',
    'REVOKE SELECT (ciphertext) ON "EncryptedCredential" FROM PUBLIC', /Unsafe PUBLIC.*EncryptedCredential/],
  ['GRANT SELECT ("descriptionOriginal") ON "SourceStatementLine" TO PUBLIC',
    'REVOKE SELECT ("descriptionOriginal") ON "SourceStatementLine" FROM PUBLIC', /Unsafe PUBLIC.*SourceStatementLine/],
  ['GRANT UPDATE ON "TenantFile" TO PUBLIC', 'REVOKE UPDATE ON "TenantFile" FROM PUBLIC', /Unsafe PUBLIC.*TenantFile/],
  ['ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT UPDATE ON TABLES TO backoffice_app',
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE UPDATE ON TABLES FROM backoffice_app', /Unsafe default/],
  ['ALTER DEFAULT PRIVILEGES GRANT USAGE ON SEQUENCES TO PUBLIC',
    'ALTER DEFAULT PRIVILEGES REVOKE USAGE ON SEQUENCES FROM PUBLIC', /Unsafe default/],
  ['CREATE FUNCTION public.fixture_definer() RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$',
    'DROP FUNCTION public.fixture_definer()', /Unreviewed SECURITY DEFINER/],
  ['CREATE TABLE "NewSecret" (id int)', 'DROP TABLE "NewSecret"', /Unclassified.*NewSecret/],
  ['CREATE VIEW "NewView" AS SELECT ciphertext FROM "EncryptedCredential"', 'DROP VIEW "NewView"', /Unclassified.*NewView/],
  ['CREATE SEQUENCE "NewSeq"', 'DROP SEQUENCE "NewSeq"', /Unclassified.*NewSeq/],
  ['ALTER TABLE "SourceStatementLine" RENAME TO hidden_line',
    'ALTER TABLE hidden_line RENAME TO "SourceStatementLine"', /partially present/],
] as const)('rolls back the whole runner on unsafe setup: %s', async (setup, restore, error) => {
  const old = await viewId()
  await adminPg.query('REVOKE INSERT ON "Account" FROM backoffice_app; REVOKE SELECT ON "SourceStatementBatch" FROM backoffice_operator')
  try {
    await adminPg.query(setup)
    try {
      expect(runGuards).toThrow(error)
      expect(await viewId()).toBe(old)
      await appDb.$queryRaw`SELECT 1 FROM "LedgerLine" LIMIT 0`
      const { rows } = await adminPg.query(`
        SELECT has_table_privilege('backoffice_app', '"Account"', 'INSERT') AS baseline,
          has_table_privilege('backoffice_operator', '"SourceStatementBatch"', 'SELECT') AS evidence`)
      expect(rows[0]).toEqual({ baseline: false, evidence: false })
    } finally {
      await adminPg.query(restore)
    }
  } finally {
    runGuards()
  }
})

it('distinguishes one missing login from a guard-only installation with neither login', async () => {
  const old = await viewId()
  await adminPg.query('ALTER ROLE backoffice_operator RENAME TO fixture_hidden_operator')
  try {
    expect(runGuards).toThrow(/Partial role setup/)
    expect(await viewId()).toBe(old)
    await adminPg.query('ALTER ROLE backoffice_app RENAME TO fixture_hidden_app')
    try {
      expect(runGuards()).toContain('not provisioned; skipped role grants')
    } finally {
      await adminPg.query('ALTER ROLE fixture_hidden_app RENAME TO backoffice_app')
    }
  } finally {
    await adminPg.query('ALTER ROLE fixture_hidden_operator RENAME TO backoffice_operator')
    runGuards()
  }
})

it('explicitly skips grants when neither evidence table has been migrated', async () => {
  await adminPg.query(`ALTER TABLE "SourceStatementLine" RENAME TO hidden_line;
    ALTER TABLE "SourceStatementBatch" RENAME TO hidden_batch`)
  try {
    expect(runGuards()).toContain('skipped role grants (source-statement tables not migrated yet)')
    await expect(appDb.$queryRaw`SELECT 1 FROM "LedgerLine" LIMIT 0`).rejects.toThrow(/permission denied/)
  } finally {
    await adminPg.query(`ALTER TABLE hidden_batch RENAME TO "SourceStatementBatch";
      ALTER TABLE hidden_line RENAME TO "SourceStatementLine"`)
    runGuards()
  }
})
