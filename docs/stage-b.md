# Stage B — local verification record

The [SDD checklist](proposals/sdd-mcp-first-hitl-assistant.md#92-sequential-build-checklist) controls the implementation order. Stage A is the deployed baseline. The review migration and all verification here are for a **disposable local database**. No production rollout or data migration is implied.

Use an empty loopback PostgreSQL database with an explicit port, name ending in `_test` and no URL options. Set `DIRECT_URL`, `DATABASE_URL` and `SPLITS_TEST_DATABASE_URL` to that same test URL. Run `pnpm db:migrate:deploy`, `pnpm db:guards`, `pnpm prisma generate`. The PrismaPg integration adapter is test-only. `pnpm test:splits-postgres` also requires local Chrome.

## M1 — destinations and imports

- Both hubs, Transactions and Upload detect missing active roles on read. A hydrated client retries same-choice setup with `upgradeOnly`, then refreshes in place. The response's `overheadWorkspace` is not a list of eligible assignments. The regression fixture preserves a synthetic legacy Business project, all 2,460 assignments and its rule.
- The shared mapper handles CSV, converted Excel, extracted PDF and attended files. Different exports with identical names remain separate by file position. An explicit row choice (even null) overrides the active rule, then the optional file default. The profile never saves the default.
- Original hash positions verify input. Storage uses the first free slot for selected occurrences. Preview replays selected counts across files; commit locks the account, rechecks suggestions and advances only from persisted rows. Skipped duplicates, exclusions, unreadable and locked counts are distinct. Previously edited bank rows retain their immutable source hash.
- `pnpm test:splits-postgres` passed 32 tests, including competing imports, stale/locked cases and a Chrome mapper run through both handlers with synthetic files. Dedup, upload, parsing, setup, routes, SQL validation (25 queries) and `pnpm build` passed. Standalone `tsc` still reports the nine pre-existing test errors listed in the handover. No provider or bank session is needed.
