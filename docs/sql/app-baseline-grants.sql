-- Runner only: pnpm db:guards runs source-statement-roles.sql FIRST in the
-- same transaction when both roles and both source tables exist.
-- Classify runtime access here, not in a second test grant script. Unknown
-- relations fail the migration rehearsal rather than inheriting write access.
BEGIN;
SET LOCAL search_path = public, pg_temp;

DO $$
DECLARE
  r record;
  login name;
  writable CONSTANT text[] := ARRAY[
    'Account', 'AccountBalanceAnchor', 'AgentUsage', 'AllocationBatch', 'AllocationLine',
    'AllocationSet', 'Applicant', 'ApplicantDocument', 'BackgroundJob', 'BalanceItem',
    'BankBrowserProfile', 'BankImportArtifact', 'BankImportCommand', 'BankImportEvent',
    'BankImportPlaybook', 'BankImportSession', 'Bill', 'CategorizationRule', 'Category',
    'CategoryGroup', 'ClientProfile', 'CloseSnapshot', 'Debt', 'DebtBalance', 'DebtPaymentRule',
    'DebtSplitBatch', 'DepreciationEntry', 'EscrowBalanceAnchor', 'EscrowEntry', 'FinancialReview',
    'FinancialStatementSet', 'FinancialStatementSnapshot', 'FixedAsset', 'FixedAssetSource', 'FxRate',
    'ImportBatch', 'ImportProfile', 'ImportStatementHeader', 'InboundEmail', 'InboundReceiptAlias',
    'InstitutionSchema', 'Invoice', 'InvoiceLineItem', 'InvoicePayment', 'InvoicePaymentSuggestion',
    'Job', 'Lease', 'LedgerChangeSet', 'Listing', 'MaintenanceRequest', 'MarginRule', 'Message',
    'MileageTrip', 'MonitorFinding', 'MovementMatch', 'OverheadProrationPolicy', 'Payee',
    'PayeeMergeReceipt', 'PeriodLock', 'PeriodLockEpoch', 'PeriodLockEvent', 'ProactiveMonitor',
    'Project', 'PropertyChangeIntent', 'PropertyProfile', 'Quote', 'QuoteLineItem', 'QuoteSection',
    'QuoteTemplate', 'Receipt', 'RetiredAllocationBatchRequest', 'RetiredDebtSplitBatchRequest',
    'RetiredLedgerChangeSetRequest', 'ReviewConfirmation', 'ReviewImportLink', 'ReviewItemState',
    'ReviewReceipt', 'RuleSuggestion', 'SavedRuleChangeReceipt', 'SecurityDepositEvent',
    'ServiceItem', 'Showing', 'StatementLine', 'StatementPeriod', 'TaxClose',
    'TaxCloseReviewProgress', 'TaxIntakeProfile', 'Tenant', 'TimeEntry', 'TimingItem', 'Transaction',
    'TransactionSplit', 'Unit', 'UserPreference', 'Vendor', 'VendorDocument', 'WorkOrder'
  ];
BEGIN
  IF current_setting('backoffice.source_roles_checked', true) IS DISTINCT FROM 'yes' THEN
    RAISE EXCEPTION 'Run db:guards: source-statement-roles.sql must validate both logins first';
  END IF;

  -- A future relation must not become accessible between migration and
  -- classification. A definer function can bypass relation grants entirely.
  IF EXISTS (
    SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
    WHERE d.defaclnamespace IN (0, 'public'::regnamespace)
      AND d.defaclobjtype IN ('r', 'S')
      AND acl.grantee IN (0, 'backoffice_app'::regrole, 'backoffice_operator'::regrole)
  ) THEN
    RAISE EXCEPTION 'Unsafe default table or sequence grants to PUBLIC or a runtime role';
  END IF;
  IF EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
      AND p.oid <> 'public.backoffice_purge_source_statements_for_owner(text)'::regprocedure
      AND (has_function_privilege('backoffice_app', p.oid, 'EXECUTE')
        OR has_function_privilege('backoffice_operator', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'Unreviewed SECURITY DEFINER routine accessible to a runtime role in public';
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO backoffice_app, backoffice_operator', current_database());

  FOR r IN
    SELECT oid, relkind, relname, relowner, relacl FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    ORDER BY relname
  LOOP
    IF r.relowner <> current_user::regrole THEN
      RAISE EXCEPTION 'Expected migration owner for public.%', r.relname;
    END IF;
    -- Includes PG17 MAINTAIN and PUBLIC column reads on evidence that
    -- would be invisible when checking the two authorized readers alone.
    IF EXISTS (SELECT FROM aclexplode(r.relacl) WHERE grantee = 0)
      OR EXISTS (SELECT FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) acl
                 WHERE a.attrelid = r.oid AND acl.grantee = 0) THEN
      RAISE EXCEPTION 'Unsafe PUBLIC privileges on public.%', r.relname;
    END IF;
    -- Evidence grants were already reconciled and verified by the first script.
    IF r.relkind = 'r' AND r.relname IN ('SourceStatementBatch', 'SourceStatementLine') THEN
      CONTINUE;
    END IF;
    IF r.relkind = 'S' AND r.oid = pg_get_serial_sequence('public."BankImportEvent"', 'id')::regclass THEN
      EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM backoffice_app, backoffice_operator', r.relname);
      IF has_sequence_privilege('backoffice_app', r.oid, 'USAGE, SELECT, UPDATE')
        OR has_sequence_privilege('backoffice_operator', r.oid, 'USAGE, SELECT, UPDATE') THEN
        RAISE EXCEPTION 'Unsafe effective sequence privileges on public.% (check PUBLIC)', r.relname;
      END IF;
      EXECUTE format('GRANT USAGE ON SEQUENCE public.%I TO backoffice_app', r.relname);
      CONTINUE;
    END IF;
    IF NOT (r.relkind = 'r' AND (r.relname = ANY(writable) OR r.relname IN
        ('_prisma_migrations', 'EncryptedCredential', 'BankPlaybook', 'SyncJob', 'TenantFile', 'FinanceExportSnapshot'))
      OR r.relkind = 'v' AND r.relname = 'LedgerLine') THEN
      RAISE EXCEPTION 'Unclassified public relation % (kind %): review app-baseline-grants.sql', r.relname, r.relkind;
    END IF;

    -- REVOKE at table scope also clears direct column grants. Verify zero
    -- effective access BEFORE granting the exact policy: this catches PUBLIC,
    -- other grantors and individual column rights without mutating shared ACLs.
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM backoffice_app, backoffice_operator', r.relname);
    FOREACH login IN ARRAY ARRAY['backoffice_app', 'backoffice_operator'] LOOP
      IF has_any_column_privilege(login, r.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
        OR has_table_privilege(login, r.oid, 'DELETE, TRUNCATE, TRIGGER') THEN
        RAISE EXCEPTION 'Unsafe effective privileges for % on public.% (check PUBLIC and column grants)', login, r.relname;
      END IF;
    END LOOP;

    IF r.relname = ANY(writable) THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO backoffice_app', r.relname);
    ELSIF r.relname = 'FinanceExportSnapshot' THEN
      EXECUTE format('GRANT SELECT, INSERT ON TABLE public.%I TO backoffice_app', r.relname);
    ELSIF r.relname IN ('EncryptedCredential', 'BankPlaybook', 'SyncJob') THEN
      EXECUTE format('GRANT SELECT ("accountId") ON TABLE public.%I TO backoffice_app', r.relname);
    ELSIF r.relname IN ('TenantFile', 'LedgerLine') THEN
      EXECUTE format('GRANT SELECT ON TABLE public.%I TO backoffice_app', r.relname);
    END IF;
  END LOOP;
  GRANT SELECT (id, "userId") ON TABLE public."Account" TO backoffice_operator;
END $$;

COMMIT;
