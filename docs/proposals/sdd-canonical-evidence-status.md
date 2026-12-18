# SDD: Canonical statement evidence status

**Proposed · 2026-12-18 · Scope: statement coverage, Review, Monitor and finance MCP**

## Decision

Keep the four existing coverage tiers for compatibility. Add a **statement evidence breakdown** to distinguish bank reconciliation from owner attestation. Make this breakdown authoritative for claims about bank reconciliation. Do not change which periods count toward coverage, handoff or review completion.

The question “Is the interval covered?” is different from “Did someone reconcile it to a bank statement?” Users should be able to answer both without opening each month.

## Evidence and root cause

In the 2025 rehearsal, three accounts each had 12 owner-attested months. `get_observed_coverage` returned `reconciled` for all three annual intervals. `get_close_status` correctly reported **0 bank-reconciled, 36 owner-attested and 276 unverified** account-months across the close. This is a reporting discrepancy, not evidence that the underlying books changed.

`src/lib/domain/observed-coverage.ts` explicitly treats `RECONCILED` and `OWNER_ATTESTED` as equally sufficient for interval coverage. The December 17 design omitted a separate owner-confirmation tier. `coverage-tier.ts` and `monitor-coverage-summary.ts` then describe both outcomes as “Reconciled in Tax Close.” Equal precedence also means the retained status can depend on read order when closes overlap.

Changing the tier itself would affect strict clients, Review gap logic and the persisted review fingerprint. Instead, keep the legacy tier as a coverage signal, document its limitation, and correct the evidence presented to humans and agents. Older clients that inspect only the tier will still need updating.

## Contract

Add one optional sibling to each `AccountObservedCoverage` row. When `STATEMENT_INTERVAL_COVERAGE_ENABLED=1`, every newly computed row includes it, even for partial coverage. When off, omit it and retain the current no-extra-reads path. Historical payloads remain readable.

```json
{
  "statementIntervalTier": "reconciled",
  "statementInterval": {
    "tier": "reconciled",
    "source": "statement-period",
    "periodStart": "2025-01-01",
    "periodEnd": "2025-12-31"
  },
  "statementEvidence": {
    "months": 12,
    "bankReconciled": 0,
    "ownerAttested": 12,
    "mismatched": 0,
    "unresolved": 0
  },
  "reconciliationNote": "12 of 12 months owner-attested; none bank-reconciled."
}
```

All counts are nonnegative integers. The four buckets sum to `months`, the number of calendar months touched by the inclusive request, including partial boundary months. These are account-month counts, not transactions, documents, days or filing conclusions. No attestation notes, personal identifiers or document contents are added.

**Only** `months > 0 && bankReconciled === months` permits “fully bank-reconciled.” A missing breakdown means **basis unknown**, not zero. On legacy `reconciled` rows show “Covered in Tax Close; evidence breakdown unavailable.” Do not infer the basis from transaction counts, balances, headers, checklist completion or a missing file.

## Resolution algorithm

1. Reuse the owned accounts, scoped statement periods and existing `scopeMonths()` in `loadTierEvidence`. No additional database query, stored status, migration or backfill.
2. Resolve one status per account/month across owned closes, independent of input order: `MISMATCHED > RECONCILED > OWNER_ATTESTED > NEEDS_REVIEW / UNVERIFIED / absent`. A bank reconciliation wins over an attestation for the same month; a mismatch wins over both. Count each month once. The last three unresolved cases share one bucket.
3. Count the resolved statuses in the same pass used by `resolveCoverageTier`. A header can establish dates, never bank reconciliation. Retain the current interval selection: mismatch first, then full affirmative coverage, then covering header, then observed/partial/unknown. Keep the two existing tier fields identical when the interval is present.
4. This result describes the account across the requested dates. It must not be used to calculate readiness for any individual close. For a selected close, `get_close_status` and `get_tax_close_workflow` remain authoritative. Never sum overlapping closes.

## Presentation and integration

Add a pure formatter/classifier in `src/lib/domain/coverage-tier.ts` shared by the domain note, Review card and Monitor grouping. Render counts with singular/plural handling. Keep existing header and observed-date explanations separate from the statement evidence.

| Evidence for 12 months | First message |
|---|---|
| 12 reconciled | Bank-reconciled for all 12 months. |
| 12 attested | 12 of 12 months owner-attested; none bank-reconciled. |
| 9 reconciled, 3 attested | Covered: 9 months bank-reconciled, 3 owner-attested. |
| 9 reconciled, 3 unresolved, covering header | Source declares the interval; 9 months bank-reconciled, 3 unresolved. |
| Any mismatch | Lead with the mismatch and affected interval; show remaining counts separately. |
| No periods, no dated header | Statement interval unknown; no bank reconciliation recorded. |

- **MCP:** update `src/lib/mcp/output-schemas.ts`, `finance-tools.ts` and `docs/finance-mcp.md`. Describe `statementIntervalTier: reconciled` as legacy full coverage, not proof of bank reconciliation. Return the specific `reconciliationNote` in both structured and text output. Agents should use the breakdown or consult close detail when absent.
- **Review:** extend `src/lib/domain/review-schemas.ts` and pass evidence through `src/components/review/review-coverage-card.tsx`. Keep `review-service.ts` gap rules, zero-row handling and `coverageFingerprint` inputs intact. A change of basis alone updates live copy without reopening a review.
- **Monitor:** split the existing affirmative label in `src/lib/domain/monitor-coverage-summary.ts` into bank-only, attested-only, mixed and legacy-unknown groups. Preserve historical snapshots; never relabel an old interval from today's evidence.
- **Tax checklist:** reuse `get_close_review_progress` for saved stages and `get_tax_close_workflow` for live blockers, readiness and next actions. Intake remains year-scoped via `get_tax_intake`. No new overview tool, checklist, approval path or document model.

## Verification and release

1. Extend `observed-coverage.test.ts` with all rows above, a partial month, a December–January span, an absent month, and reversed overlap order for every affirmative/mismatch pairing. Assert count conservation and identical legacy intervals.
2. In `observed-coverage.postgres.ts`, seed owned and unrelated periods on disposable Postgres. Verify isolation, one count per month, the 36-attestation reproduction, and flag-off response/query behavior. Compare to close counts only for a single matching close and scope.
3. Exercise MCP output validation and text in `finance.test.ts`, Review serialization and rendering, and `monitor-coverage-summary.test.ts` with legacy and new payloads. In `review-service.postgres.ts`, verify unchanged gaps, completion and fingerprint when only the evidence basis changes. Mismatches must still block completion.
4. Ship schema readers, producer and copy together. Smoke-test an attested, mixed and bank-only interval against the corresponding period details. Verify no attested or mixed interval is labeled fully bank-reconciled and the existing checklist reports unchanged blockers.
5. If a consumer fails, revert the additive change as a unit; no data rollback. While on legacy output, consult `get_close_status` before making any reconciliation claim. Consider renaming the legacy tier to `covered` only in a future versioned contract.
