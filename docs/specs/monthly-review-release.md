# Monthly Review release and rollback

Release to all owners after Samuel authorizes shipping. A push to `main`
starts the web deploy independently of CI. The bank worker is separate.

## Before shipping

1. Fetch `origin/main`, verify it is an ancestor of the tested candidate and
   confirm the bank-account production record (`0647464`) is included. If
   `main` moved, integrate and retest before release.
2. Record the current Fly image and flag values. On 2026-12-23 the web app
   was v396 (`12e0131`), with interval coverage and broad batches both `1`,
   rules unset and the web kill switch default-on. No new migration or guard
   install is required relative to that version. Production already had
   `20261223000200_restrict_account_deletion`, period guards and split guards.
3. Keep `STATEMENT_INTERVAL_COVERAGE_ENABLED=1`. Verify
   `REVIEW_PILOT_ENABLED` is unset or `1`. Leave broad batches as configured.
   Stage `REVIEW_RULES_ENABLED=1` for the web deployment. Check for unrelated
   staged changes first. The MCP review handoff stays read-only.
4. Tell owners that previously deferred, dismissed or finished work may
   reopen once. Imports without statement dates may need fresh evidence.
   Review completion does not establish bank reconciliation or Tax Close approval.

## Verify the release

Check the **Deploy to Fly.io** workflow for the exact `main` SHA, Fly image
and `/api/health`. Verify the running flags. On Samuel's account, use
read-only checks of the Review list, live detail, statement warnings and
rule suggestions. Use disposable fixtures for writes, including a partial
batch, receipt recovery and a separate future-rule confirmation.

## Roll back

- Rule issue: set `REVIEW_RULES_ENABLED=0`. Manual categorization remains
  available. Previously saved rules still run on import.
- Incorrect writes, completion or receipts: disable web Review with
  `REVIEW_PILOT_ENABLED=0` and verify the routes are unavailable. Prefer a
  forward fix. If the app needs an image rollback, restore the recorded image
  with Review **still disabled**. The v396 category correction code cannot
  restore the project on a combined category-and-project receipt.
- Recheck health and flags. Keep records and receipts intact. Re-enable
  Review only after testing corrections against receipts from both versions.
  Pausing rules and correcting historical transactions require separate owner
  decisions; a rollback does neither.
