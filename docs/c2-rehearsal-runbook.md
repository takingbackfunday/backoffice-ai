# C2 rehearsal runbook: isolated deployment, real OAuth and browser handoff

**Purpose:** complete the remaining C2 enablement rehearsal in
[the C2 release review](c2-release-review.md): proposal → owner review →
apply/discard → status, stale/expired handling, and verified owner erasure,
exercised through the real Clerk OAuth/client and browser handoff against a
disposable deployment. The operator CLI layer (`retire-due` / `erase-owner`)
was already rehearsed locally on 2026-12-11 against a throwaway PostgreSQL
database (see the rehearsal record in the release review); this runbook
covers the interactive layer only.

This runbook authorizes nothing by itself. It never touches the production
database, the production Clerk instance, or the production Fly app, and it
never sets `MCP_FINANCE_CHANGE_SETS_ENABLED` anywhere persistent. Never
commit secrets or paste them into chat/tickets.

## Recommended shape: local dev server + disposable Neon project

The app uses the Neon serverless adapter, so a local PostgreSQL is not a
drop-in for `pnpm dev` (see [the staging preview runbook](staging-mcp-preview.md)).
Run the dev server against a **new, empty Neon project** (not a branch of
production — seeding must be synthetic only) and a **Clerk development
instance**. A Fly staging app (`fly.staging.toml`, app `backoffice-ai-staging`,
not yet created) is an equivalent alternative if localhost OAuth proves
awkward; everything below applies with that app's URL substituted.

## 1. What the operator (you) prepares

- A Clerk **development** instance (never production) with:
  - an MCP server entry for `http://localhost:3000/mcp`, PKCE enabled,
    audience-bearing tokens (per [Enable the server](finance-mcp.md#enable-the-server-operator));
  - custom OAuth scopes `finance:read` and `finance:write`;
  - two test users — the rehearsal **owner** and a **foreign** user — and
    their Clerk `user_...` IDs noted privately (kept out of tickets/commits).
- A disposable Neon project; copy its pooled (`DATABASE_URL`) and direct
  (`DIRECT_URL`) connection strings privately.
- An MCP client that supports remote HTTP + OAuth (Claude Code or OpenCode).

## 2. Environment (local shell or untracked env file only)

```sh
export DATABASE_URL='<neon-pooled-url>'            # rehearsal project only
export DIRECT_URL='<neon-direct-url>'              # rehearsal project only
export NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY='pk_test_...'
export CLERK_SECRET_KEY='sk_test_...'
export NEXT_PUBLIC_APP_URL='http://localhost:3000'
export NEXT_PUBLIC_CLERK_SIGN_IN_URL='/sign-in'
export NEXT_PUBLIC_CLERK_SIGN_UP_URL='/sign-up'
export NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL='/dashboard'
export NEXT_PUBLIC_CLERK_AFTER_SIGN_UP_URL='/dashboard'
export MCP_RESOURCE_URL='http://localhost:3000/mcp'
export MCP_FINANCE_CHANGE_SETS_ENABLED=1
export CLOSE_VELOCITY_ENABLED=1
# Optional, only for Flow 6: export MCP_DIRECT_APPROVAL_ENABLED=1
```

## 3. Prepare the rehearsal database

```sh
DIRECT_URL="$DIRECT_URL" pnpm prisma db push
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f docs/sql/period-lock-guard.sql
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f docs/sql/ledger-line-view.sql
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f docs/sql/split-sum-guard.sql
```

Seed synthetic data through the app UI as the owner test user: create one
USD checking account, import a tiny CSV (3 rows, e.g. `2026-11-01,Coffee,-4.50`),
create a `Travel` expense category and one property project. Note the
account/project/category IDs from the UI or `list_*` tools for the flows.

## 4. Start the app and check discovery

```sh
pnpm dev   # http://localhost:3000
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/mcp   # expect 401, not a redirect
curl -fsS http://localhost:3000/.well-known/oauth-protected-resource/mcp
```

Connect the MCP client to `http://localhost:3000/mcp`, sign in as the owner
test user, and authorize `finance:read` + `finance:write`. Verify
`tools/list` includes `propose_transaction_change_set`,
`propose_categorization_rule_change_set`, and `get_transaction_change_set`.
(Optional gating check: restart the dev server without
`MCP_FINANCE_CHANGE_SETS_ENABLED` and confirm all three are absent, then
restore the flag.)

## 5. Flows

Use fresh UUIDs as `requestId` per proposal. Keep the transaction IDs from
`list_transactions` for the rehearsal account.

1. **Apply (transaction change set).** `propose_transaction_change_set` with
   one transaction and `changes: { projectId: <property project> }`. Open
   the returned `reviewPath` in the browser as the owner; confirm the review
   shows the exact before/after patch; approve/apply. Expect: status
   `applied`, and `list_transactions` shows only that row's project changed.
2. **Discard.** Propose a second change (different transaction), open its
   review, discard. Expect: status `discarded`, ledger unchanged.
3. **Stale.** Propose two competing changes to the same transaction; apply
   the second in the browser; then try to apply the first. Expect: refusal
   (stale/conflict), no partial write.
4. **Expired.** Propose a change, then force expiry in the rehearsal DB:
   `UPDATE "LedgerChangeSet" SET "expiresAt" = now() - interval '1 minute' WHERE "requestId" = '<uuid>';`
   Opening/applying its review and `get_transaction_change_set` must report
   expired/refused, with no ledger write.
5. **Rule change set.** `preview_categorization_rule` over the rehearsal
   account with a `description contains` condition matching a seeded row,
   then `propose_categorization_rule_change_set` with the same scope,
   `targetCategoryId: <Travel>`, and a fresh `requestId`. Review and apply
   in the browser; expect only matched, eligible rows re-categorized.
6. **MCP resolve (optional; needs `MCP_DIRECT_APPROVAL_ENABLED=1` and a dev
   server restart).** Propose via MCP, read
   `get_transaction_change_set_review`, then resolve apply via MCP only
   after explicit owner confirmation in chat. Without the flag, confirm the
   resolve tools are absent from `tools/list` (browser-only approval).

## 6. Retention and erasure (rehearsal DB)

```sh
export C2_RETENTION_DATABASE_URL="$DIRECT_URL"
pnpm ledger:retention retire-due
# Backdate the discarded proposal from Flow 2, then re-run:
# UPDATE "LedgerChangeSet" SET "purgeAt" = now() - interval '1 hour' WHERE "requestId" = '<flow-2-uuid>';
pnpm ledger:retention retire-due   # expect retired >= 1; re-proposing that requestId now returns 410
pnpm ledger:retention erase-owner <foreign-test-user-id> --confirm-owner=<foreign-test-user-id> --access-revoked-and-drained
```

Expect erasure counts for the foreign user only, zero C2 rows left for them
in the rehearsal DB, and the owner's proposals untouched. (The command
refuses wrong confirmations/flags — see the 2026-12-11 rehearsal record.)

## 7. Record and tear down

Record outcomes (date, commit, per-flow pass/fail) **without tokens, user
IDs, or ledger details**, following the release-review checklist. Then:
stop the dev server, delete the disposable Neon project, and remove the
test users / MCP entry from the Clerk development instance. Leave nothing
running with a flag on. Production enablement still needs its own separate
authorization to set `MCP_FINANCE_CHANGE_SETS_ENABLED=1`.
