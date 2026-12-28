-- Source-statement roles: grants only, for PRE-EXISTING dedicated LOGIN roles.
-- db:guards runs this BEFORE app-baseline-grants.sql, as the table owner
-- (e.g. Neon neondb_owner) on a direct connection. Creates/alters NO
-- roles and changes NO memberships; aborts if a role is missing, unsafe, is a
-- member of another role, or owns a protected object. No secrets, no
-- ownership changes, no blanket grants (ledger baseline: see runbook).
BEGIN;
SET LOCAL search_path = public, pg_temp;
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('backoffice_app', 'backoffice_operator')) <> 2
     OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('backoffice_app', 'backoffice_operator')
                AND (NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
     OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
                WHERE r.rolname IN ('backoffice_app', 'backoffice_operator'))
     OR EXISTS (SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
                WHERE d.datname = current_database() AND r.rolname IN ('backoffice_app', 'backoffice_operator'))
     OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
                WHERE r.rolname IN ('backoffice_app', 'backoffice_operator')
                  AND c.relnamespace = 'public'::regnamespace)
     OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles r ON r.oid = p.proowner
                WHERE r.rolname IN ('backoffice_app', 'backoffice_operator') AND n.nspname = 'public')
     OR EXISTS (SELECT 1 FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner
                WHERE r.rolname IN ('backoffice_app', 'backoffice_operator') AND n.nspname = 'public')
  THEN RAISE EXCEPTION 'source statement roles missing or unsafe; provision dedicated login roles first';
  END IF;
END $$;
REVOKE ALL ON SCHEMA public FROM backoffice_app, backoffice_operator;
GRANT USAGE ON SCHEMA public TO backoffice_app, backoffice_operator;
REVOKE ALL ON TABLE public."SourceStatementBatch", public."SourceStatementLine" FROM backoffice_app, backoffice_operator;
GRANT SELECT, INSERT ON TABLE public."SourceStatementBatch", public."SourceStatementLine" TO backoffice_app;
GRANT SELECT ON TABLE public."SourceStatementBatch", public."SourceStatementLine" TO backoffice_operator;
REVOKE ALL ON FUNCTION public.backoffice_purge_source_statements_for_owner(text) FROM PUBLIC, backoffice_app, backoffice_operator;
GRANT EXECUTE ON FUNCTION public.backoffice_purge_source_statements_for_owner(text) TO backoffice_operator;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p JOIN pg_class b ON b.oid = 'public."SourceStatementBatch"'::regclass
    WHERE p.oid = 'public.backoffice_purge_source_statements_for_owner(text)'::regprocedure
      AND p.prosecdef AND p.proowner = b.relowner AND p.proconfig = ARRAY['search_path=public, pg_temp']
      AND has_function_privilege('backoffice_operator', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('backoffice_app', p.oid, 'EXECUTE')
      AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
         WHERE acl.grantee <> p.proowner AND (acl.grantee <> 'backoffice_operator'::regrole OR acl.is_grantable))
  ) OR EXISTS (
    SELECT FROM pg_roles r CROSS JOIN pg_class c
    WHERE r.rolname IN ('backoffice_app', 'backoffice_operator')
      AND c.oid IN ('public."SourceStatementBatch"'::regclass, 'public."SourceStatementLine"'::regclass)
      AND (NOT has_schema_privilege(r.oid, 'public', 'USAGE')
        OR has_schema_privilege(r.oid, 'public', 'CREATE')
        OR has_database_privilege(r.oid, current_database(), 'CREATE')
        OR NOT has_table_privilege(r.oid, c.oid, 'SELECT')
        OR (r.rolname = 'backoffice_app' AND NOT has_table_privilege(r.oid, c.oid, 'INSERT'))
        OR has_any_column_privilege(r.oid, c.oid, 'UPDATE, REFERENCES, SELECT WITH GRANT OPTION, INSERT WITH GRANT OPTION')
        OR has_table_privilege(r.oid, c.oid, 'DELETE, TRUNCATE, TRIGGER')
        OR (r.rolname = 'backoffice_operator' AND has_any_column_privilege(r.oid, c.oid, 'INSERT')))
  ) THEN RAISE EXCEPTION 'unsafe effective source privileges or purge configuration';
  END IF;
END $$;
-- Transaction-local ordering guard: never apply the baseline on its own.
SET LOCAL backoffice.source_roles_checked = 'yes';
COMMIT;
