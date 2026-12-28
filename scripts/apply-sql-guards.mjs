/**
 * Applies the idempotent docs/sql guard scripts (ledger-line-view,
 * period-lock-guard, split-sum-guard, source-statement-guard) against
 * DIRECT_URL and verifies the generated view/functions/triggers exist.
 *
 * Usage: DIRECT_URL="postgresql://..." pnpm db:guards
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import pg from 'pg'

const url = process.env.DIRECT_URL
if (!url || /@localhost\/x$/.test(url) || /-pooler\./i.test(url)) {
  console.error('db:guards: set DIRECT_URL to the direct migration connection.')
  process.exit(1)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SQL_FILES = [
  'docs/sql/ledger-line-view.sql',
  'docs/sql/period-lock-guard.sql',
  'docs/sql/split-sum-guard.sql',
  'docs/sql/source-statement-guard.sql',
]

const client = new pg.Client({
  connectionString: url,
})

// Keep the standalone SQL scripts transactional, but commit the runner's view
// replacement, guard checks and grants together. A failed sync must not drop
// the live LedgerLine grants or leave a newly authorized purge operator.
async function apply(file) {
  const sql = readFileSync(join(root, file), 'utf8')
  const body = /^(?:--[^\n]*\n|\s)*BEGIN;\s*([\s\S]+?)\s*COMMIT;\s*$/i.exec(sql)?.[1]
  if (!body || /^\s*(?:BEGIN|COMMIT|ROLLBACK)\s*;/im.test(body)) {
    throw new Error(`Expected a single BEGIN; … COMMIT; wrapper in ${file}`)
  }
  await client.query(body)
}

try {
  await client.connect()
  await client.query("BEGIN; SET LOCAL search_path = public, pg_temp; SET LOCAL lock_timeout = '5s'")
  for (const file of SQL_FILES) await apply(file)

  const view = await client.query(`SELECT to_regclass('public."LedgerLine"') AS reg`)
  if (!view.rows[0]?.reg) throw new Error('LedgerLine view missing after applying guards')

  const fns = await client.query(`
    SELECT proname FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND proname IN ('backoffice_check_period', 'backoffice_guard_dated_row',
                      'backoffice_resolve_invoice_owner', 'backoffice_check_split_sum',
                      'backoffice_purge_source_statements_for_owner',
                      'backoffice_source_statement_immutable',
                      'backoffice_source_statement_batch_validate',
                      'backoffice_source_statement_line_validate')
  `)
  const foundFns = new Set(fns.rows.map(r => r.proname))
  for (const name of ['backoffice_check_period', 'backoffice_guard_dated_row', 'backoffice_resolve_invoice_owner', 'backoffice_check_split_sum', 'backoffice_purge_source_statements_for_owner', 'backoffice_source_statement_immutable', 'backoffice_source_statement_batch_validate', 'backoffice_source_statement_line_validate']) {
    if (!foundFns.has(name)) throw new Error(`Missing guard function: ${name}`)
  }

  const triggers = await client.query(`
    SELECT c.relname AS table_name, t.tgname AS trigger_name, t.tgenabled AS enabled
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname = 'public'
  `)
  const triggerSet = new Set(triggers.rows.map(r => `${r.table_name}.${r.trigger_name}`))
  const triggerEnabled = new Map(triggers.rows.map(r => [`${r.table_name}.${r.trigger_name}`, r.enabled]))
  const expected = [
    'Transaction.backoffice_period_guard',
    'Invoice.backoffice_period_guard',
    'InvoicePayment.backoffice_period_guard',
    'PeriodLock.backoffice_period_lock_gate',
    'TransactionSplit.backoffice_transaction_split_sum',
    'Transaction.backoffice_transaction_amount_split_sum',
  ]
  // Source-statement triggers exist only once the F1 tables are migrated;
  // on a pre-migration database the guard functions above still install.
  const sourceTables = await client.query(`
    SELECT to_regclass('public."SourceStatementBatch"') AS batch_reg,
           to_regclass('public."SourceStatementLine"') AS line_reg
  `)
  const batchReg = sourceTables.rows[0]?.batch_reg
  const lineReg = sourceTables.rows[0]?.line_reg
  if (Boolean(batchReg) !== Boolean(lineReg)) {
    throw new Error(`Source statement tables partially present (batch=${batchReg ?? 'missing'}, line=${lineReg ?? 'missing'}); expected both or neither`)
  }
  if (batchReg) {
    expected.push(
      'SourceStatementBatch.backoffice_source_statement_batch_insert_guard',
      'SourceStatementBatch.backoffice_source_statement_supersession_cycle',
      'SourceStatementBatch.backoffice_source_statement_immutable',
      'SourceStatementBatch.backoffice_source_statement_truncate_guard',
      'SourceStatementLine.backoffice_source_statement_line_insert_guard',
      'SourceStatementLine.backoffice_source_statement_immutable',
      'SourceStatementLine.backoffice_source_statement_truncate_guard',
    )
  }
  const missing = expected.filter(key => !triggerSet.has(key))
  if (missing.length > 0) {
    throw new Error(`Missing expected triggers: ${missing.join(', ')}`)
  }
  const disabled = expected.filter(key => triggerEnabled.get(key) !== 'O')
  if (disabled.length > 0) {
    throw new Error(`Expected origin-enabled triggers: ${disabled.join(', ')}`)
  }

  console.log(`apply-sql-guards: verified view, ${foundFns.size} functions and ${expected.length} key triggers`)
  console.log(`apply-sql-guards: ${triggers.rows.length} public triggers installed`)

  const roleCheck = await client.query(`
    SELECT rolname FROM pg_roles
    WHERE rolname IN ('backoffice_app', 'backoffice_operator')
    ORDER BY rolname
  `)
  const foundRoles = roleCheck.rows.map(r => r.rolname)
  if (foundRoles.length === 1) {
    throw new Error(`Partial role setup: found only ${foundRoles[0]}; provision both backoffice_app and backoffice_operator`)
  }
  let result = 'backoffice_app/backoffice_operator not provisioned; skipped role grants'
  if (foundRoles.length === 2) {
    if (batchReg) {
      await apply('docs/sql/source-statement-roles.sql')
      await apply('docs/sql/app-baseline-grants.sql')
      result = 'synced grants for backoffice_app and backoffice_operator'
    } else {
      result = 'skipped role grants (source-statement tables not migrated yet)'
    }
  }
  await client.query('COMMIT')
  console.log(`apply-sql-guards: ${result}`)
} catch (err) {
  await client.query('ROLLBACK').catch(() => {})
  console.error('apply-sql-guards: failed —', err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await client.end().catch(() => {})
}
