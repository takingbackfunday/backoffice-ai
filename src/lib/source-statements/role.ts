import type { Prisma } from '@/generated/prisma/client'

export const SOURCE_CAPTURE_ROLE = 'backoffice_app' as const
type Row = Record<string, string | boolean | number | null>
type PrivRow = { table_name: string; privilege: string; granted: boolean | null }
type TrigRow = { table_name: string; trigger_name: string; func_name: string; enabled: string; trusted: boolean; kind: number }
const TRIGGERS = [
  // pg_trigger.tgtype = ROW 1 | BEFORE 2 | INSERT 4 | DELETE 8 | UPDATE 16 | TRUNCATE 32
  ['SourceStatementBatch', 'batch_insert_guard', 'batch_validate', 7],
  ['SourceStatementBatch', 'supersession_cycle', 'supersession_check', 5],
  ['SourceStatementBatch', 'immutable', 'immutable', 27],
  ['SourceStatementBatch', 'truncate_guard', 'truncate_guard', 34],
  ['SourceStatementLine', 'line_insert_guard', 'line_validate', 7],
  ['SourceStatementLine', 'immutable', 'immutable', 27],
  ['SourceStatementLine', 'truncate_guard', 'truncate_guard', 34],
] as const

// Check the actual login on the same transaction connection before any
// evidence access. Never infer privileges from the URL or cache a pass.
export async function assertSourceCaptureRole(tx: Prisma.TransactionClient): Promise<void> {
  const [row] = await tx.$queryRaw<Row[]>`
    SELECT session_user::text AS session_user, current_user::text AS current_user, r.rolcanlogin AS can_login,
      (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) AS unsafe_attrs,
      (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS membership_count,
      to_regclass('public."SourceStatementBatch"') IS NOT NULL AS batch_exists,
      to_regclass('public."SourceStatementLine"') IS NOT NULL AS line_exists,
      to_regprocedure('public.backoffice_purge_source_statements_for_owner(text)') IS NOT NULL AS purge_exists,
      has_function_privilege(session_user, to_regprocedure('public.backoffice_purge_source_statements_for_owner(text)'), 'EXECUTE') AS purge_execute,
      has_schema_privilege(session_user, 'public', 'CREATE') AS schema_create,
      has_schema_privilege(session_user, 'public', 'USAGE') AND
        NOT has_database_privilege(session_user, current_database(), 'CREATE') AND
        current_setting('session_replication_role') = 'origin' AS safe_session,
      EXISTS (SELECT FROM pg_class c
        WHERE c.oid IN (to_regclass('public."SourceStatementBatch"'), to_regclass('public."SourceStatementLine"'))
        AND has_any_column_privilege(r.oid, c.oid,
          'UPDATE, REFERENCES, SELECT WITH GRANT OPTION, INSERT WITH GRANT OPTION')) AS unsafe_columns,
      ((SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid
          AND c.oid IN (to_regclass('public."SourceStatementBatch"'), to_regclass('public."SourceStatementLine"')))
       + (SELECT count(*)::int FROM pg_database d WHERE d.datname = current_database() AND d.datdba = r.oid)
       + (SELECT (n.nspowner = r.oid)::int FROM pg_namespace n WHERE n.nspname = 'public')
       + (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = 'backoffice_purge_source_statements_for_owner' AND p.proowner = r.oid)) AS owned_count
      , EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_proc h ON h.oid = to_regprocedure('public.backoffice_source_statement_purge_active()')
        JOIN pg_roles op ON op.rolname = 'backoffice_operator'
        JOIN pg_class b ON b.oid = to_regclass('public."SourceStatementBatch"')
        JOIN pg_class l ON l.oid = to_regclass('public."SourceStatementLine"')
        WHERE p.oid = to_regprocedure('public.backoffice_purge_source_statements_for_owner(text)')
          AND p.prosecdef AND NOT h.prosecdef AND p.proowner = h.proowner
          AND p.proowner = b.relowner AND p.proowner = l.relowner AND p.proowner <> op.oid
          AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND h.proconfig = p.proconfig
          AND op.rolcanlogin AND NOT (op.rolsuper OR op.rolcreaterole OR op.rolcreatedb OR op.rolreplication OR op.rolbypassrls)
           AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = op.oid)
           AND NOT has_schema_privilege(op.oid, 'public', 'CREATE')
           AND NOT has_database_privilege(op.oid, current_database(), 'CREATE')
           AND NOT EXISTS (SELECT FROM pg_class c WHERE c.oid IN (b.oid, l.oid)
             AND (has_any_column_privilege(op.oid, c.oid, 'INSERT, UPDATE, REFERENCES, SELECT WITH GRANT OPTION')
               OR has_table_privilege(op.oid, c.oid, 'DELETE, TRUNCATE, TRIGGER')))
          AND has_function_privilege(op.oid, p.oid, 'EXECUTE')
          AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
            WHERE acl.grantee <> p.proowner AND (acl.grantee <> op.oid OR acl.is_grantable))
      ) AS safe_purge
    FROM pg_roles r WHERE r.rolname = session_user`
  if (!row) throw new Error('SOURCE_STATEMENT_ROLE_GATE_FAILED: session role not found in pg_roles')
  const reasons: string[] = []
  if (row.session_user !== SOURCE_CAPTURE_ROLE) reasons.push(`session_user must be ${SOURCE_CAPTURE_ROLE} (got ${row.session_user})`)
  if (row.current_user !== row.session_user) reasons.push('SET ROLE detected: current_user must equal session_user')
  if (row.can_login !== true) reasons.push('session role cannot login')
  if (row.unsafe_attrs !== false || row.safe_session !== true) reasons.push('unsafe session or privileged login')
  if (row.membership_count !== 0) reasons.push(`${SOURCE_CAPTURE_ROLE} is a member of another role`)
  if (row.owned_count !== 0) reasons.push(`${SOURCE_CAPTURE_ROLE} owns the database, schema public, a source table or the purge function`)
  if (!row.batch_exists) reasons.push('missing table public."SourceStatementBatch"')
  if (!row.line_exists) reasons.push('missing table public."SourceStatementLine"')
  if (!row.purge_exists) reasons.push('missing purge function public.backoffice_purge_source_statements_for_owner(text)')
  if (row.purge_execute !== false) reasons.push('purge EXECUTE granted to capture role (operator-only)')
  if (row.safe_purge !== true) reasons.push('unsafe purge configuration')
  if (row.schema_create !== false) reasons.push('CREATE granted on schema public')
  if (row.unsafe_columns !== false) reasons.push('column-level UPDATE, REFERENCES or grant option on a source statement table')

  const privs = await tx.$queryRaw<PrivRow[]>`
    WITH t(table_name, table_oid) AS (VALUES
        ('SourceStatementBatch', to_regclass('public."SourceStatementBatch"')),
        ('SourceStatementLine', to_regclass('public."SourceStatementLine"'))),
      p(privilege) AS (SELECT unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES']))
    SELECT t.table_name, p.privilege, has_table_privilege(session_user, t.table_oid, p.privilege) AS granted FROM t CROSS JOIN p`
  if (privs.length !== 14) reasons.push('incomplete privilege check')
  for (const p of privs) {
    if (['SELECT', 'INSERT'].includes(p.privilege) && p.granted !== true) reasons.push(`missing ${p.privilege} on ${p.table_name}`)
    if (['UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES'].includes(p.privilege) && p.granted !== false) reasons.push(`forbidden ${p.privilege} on ${p.table_name}`)
  }

  const trigs = await tx.$queryRaw<TrigRow[]>`
    SELECT c.relname::text AS table_name, t.tgname::text AS trigger_name, t.tgenabled::text AS enabled,
      p.proname::text AS func_name, t.tgtype::int AS kind,
      (p.proowner = c.relowner AND p.pronamespace = n.oid AND NOT p.prosecdef AND t.tgqual IS NULL
        AND p.proconfig = ARRAY['search_path=public, pg_temp']
        AND (t.tgtype <> 5 OR (t.tgdeferrable AND t.tginitdeferred))) AS trusted
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE NOT t.tgisinternal AND n.nspname = 'public' AND c.relname IN ('SourceStatementBatch', 'SourceStatementLine')`
  const byKey = new Map(trigs.map(t => [`${t.table_name}.${t.trigger_name}`, t]))
  if (trigs.length !== TRIGGERS.length) reasons.push('unexpected source triggers')
  const prefix = 'backoffice_source_statement_'
  for (const [table, trigger, func, kind] of TRIGGERS) {
    const name = `${table}.${prefix}${trigger}`
    const t = byKey.get(name)
    if (!t?.trusted || t.enabled !== 'O' || t.func_name !== prefix + func || t.kind !== kind) reasons.push(`unsafe guard trigger ${name}`)
  }
  if (reasons.length > 0) throw new Error(`SOURCE_STATEMENT_ROLE_GATE_FAILED: ${reasons.join('; ')}`)
}
