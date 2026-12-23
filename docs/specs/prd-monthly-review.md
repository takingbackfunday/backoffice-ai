# PRD: Monthly Review — fewer decisions next month

**Status:** Releases 1–3 built, not yet released; Stage C surfaces in §4 are shipped/flag-gated · **Date:** 2026-12-23 (first written 2026-12-19) · **Users:** Personal, freelance and property owners · **Surface:** `/review` and the handoff from Upload; flag-gated read-only surfaces (MCP review handoff, Activity feed) read the same domain

**Companion:** [Stage B SDD](../proposals/sdd-mcp-first-hitl-assistant.md) · **Related:** [Bank account management](./prd-bank-account-management.md), [Canonical statement evidence status](../proposals/sdd-canonical-evidence-status.md)

**Product promise:** Show me what needs attention, help me resolve it once, and tell me what I can confidently consider done.

## 1. Why change Review?

The strongest parts of Review are individual decisions. An owner can exclude one charge from a cleaning batch, distinguish rent from a refundable deposit, and see a receipt. The work around those decisions is harder than it needs to be.

Rechecked against the current implementation (2026-12-23):

- A first-time owner with 26 accounts faced 26 unchecked boxes. Changing December's dates to November still submitted a December label.
- One categorized November 30 purchase yielded zero date gaps and allowed completion for November 1–30. That purchase establishes activity on one day, not coverage of a month.
- After a new uncategorized entry appeared, the list still said **Finished** while the detail showed **In progress**.
- After a receipt existed, even a rename submitted unchanged scope fields and was rejected.
- Upload evaluates saved rules. Review groups similar descriptions or payees, but its category picker never requests the category preview API's read-only existing-rule dry-run — and that check itself requires a target category first. Applying a category only changes the selected rows. The same work can recur next month.

**Success looks like:** An owner with 250 transactions can identify the outstanding decisions at a glance, handle recurring merchants in batches, and leave with a specific list of any missing evidence. Next month, rules they chose to save reduce repeat work.

**Out of scope:** A new dashboard, a financial health score, AI-generated explanations, unattended ledger changes, automatic historical recategorization, replacing reconciliation and approval in Tax Close, or bank-account rename, archive and deletion ([Bank Accounts](./prd-bank-account-management.md)). Flag-gated neighbours are not part of this PRD: proactive monitors (`PROACTIVE_MONITORS_ENABLED`, monitor definitions and findings; no ledger writes), the Activity feed (`GLOBAL_IA_V2_ENABLED`, read-only receipts and findings), the spending/FX panel below totals (`REVIEW_SPENDING_FX_ENABLED`, read-only), and invoice follow-up drafts (`REVIEW_FREELANCER_ENABLED`, draft-only, never sends).

## 2. The experience

### Open directly into the work

Illustrative first visit. Counts below describe decisions, not transactions. Statement issues are separate.

```text
November 2026 ▾                         Edit accounts
248 transactions · 8 accounts · 18 outside this review

12 decisions left
  6 merchant groups · 18 transactions
  3 project assignments
  2 possible rent payments
  1 possible duplicate

[ Review next: possible duplicate ]

Statements: 2 accounts need checking            View ›
224 other transactions need no action           Show ›
Totals and activity                            Show ›
```

The headline, next action and any evidence warning must be visible before the long lists on a phone. Keep the queue browsable: an owner may want to handle rent first. A statement warning must never make categorization inaccessible.

### Make one decision, then move on

```text
November · 6 decisions left                         Back

Bright Cleaning                              −$180.00
☑ Nov 03   Bright Cleaning                    −$60.00
☑ Nov 10   Bright Cleaning                    −$60.00
☑ Nov 17   Bright Cleaning                    −$60.00

Category   [ Cleaning & maintenance ▾ ]
Property   [ Choose, or leave for later ▾ ]   (property/freelance only)
☐ Offer to save this for future imports

[ Skip for now ]                 [ Apply to 3 entries ]
```

Unchecking one row updates the preview to **2 entries · −$120.00**. Apply changes those two only. The excluded entry remains in the queue. Show a compact confirmation with **View receipt** and advance after success. If the owner opted into a future rule, show its separate preview before advancing.

### Leave with an accurate summary

```text
November 2026 · 8 selected accounts

Transactions     All imported entries handled
Statements       6 accounts covered · 2 coverage unverified
                 Checking: only Nov 30 activity observed
                 Card: records end Nov 14

[ Add statements ]           [ Finish with open items ]
```

“Handled” means no outstanding decisions for the imported records. It does not imply every row was manually inspected. Show deferred and dismissed counts separately when present — deferred appears as **Later** alongside **N left**, never added twice. When statement-interval coverage is off, label statements **Coverage unverified**, not covered. The owner can leave at any point; saved progress survives reload.

## 3. Product requirements

### A. Scope without a setup form

1. Offer **Resume** for an unfinished review, showing dates and account count. If several exist, show the most recently used first and make the others accessible. Never merge scopes automatically.
2. Otherwise default to the previous calendar month. Suggest accounts with activity **plus** accounts from the last comparable monthly review, including those now silent and those since archived. Show how many are excluded and let the owner inspect them. Never treat missing data — or an archived label — as proof an account is dormant or closed. Archived accounts remain valid historical scope and prior-review suggestions.
3. Keep month, searchable account selection, select all/clear and custom dates under the date and account controls. Generate the label from dates unless explicitly renamed. A custom period must not shift the next monthly default. Label archived accounts **Archived** and disambiguate same-name accounts by institution, type, currency and short reference wherever selected accounts appear — never by name alone.
4. Preview scope and counts without creating a saved review on page load. Start on explicit action; reuse an exact existing scope where appropriate. If there are no records, offer **Import transactions** and **Choose another month**. Never celebrate an empty month.
5. From Upload, preserve the imported account and actual date range. Label that limited scope clearly. Never silently widen it to a whole month or to other accounts. Only active accounts can receive uploads, including inside a review: if the destination was archived after preview, stop and say to restore it in [Bank Accounts](./prd-bank-account-management.md) first — never silently substitute another account; the owner may explicitly restore it or choose another active account.
6. After a recorded decision, allow a review-label-only edit. Replace the locked scope editor with **Start a separate review** and explain why. Keep prior receipts attached to the original scope. Renaming a bank account in Bank Accounts is separate and never rewrites this scope or its receipts.

### B. One queue, one primary action

- Count each actionable group or exception once. Show affected transaction counts alongside groups. **N left** counts undecided items; deferred items appear as **Later** beside it, never added twice. A dismissal is explicit, excluded from **N left**, visible in history, reversible and counted separately.
- Default order: possible duplicates, rent/deposit decisions, category groups, individual exceptions, then outstanding assignments. Within a type, use oldest date then stable ID. A possible repeat on a rent candidate must be visible before recording payment.
- Outstanding assignments are grouped by merchant and currency, so entries left for later do not become one decision each. Split, linked and locked entries stay one per entry. A group can be assigned in part; blocked entries (tax allocation, closed tax year) are named and can be unchecked. This works whether or not `REVIEW_BROAD_BATCH_ENABLED` is on.
- Recompute after each confirmed action. Categorizing a transaction can expose an outstanding project assignment. Use “N left” rather than a fixed denominator that becomes misleading.
- **Skip for now** defers without applying. **Back** exits the drawer without a decision. When only deferred items remain, offer **Review later items** or **Finish with open items**. Never loop automatically through skipped work.
- Retain rent/deposit comparison, explicit deposit confirmation, eligible Project assignment controls (active assignable destinations for the business type — Personal/overhead built-ins for business types only — plus the explicit no-project choice), per-action blocks (locked period and split/linked for all; active tax allocation for category and assignment actions; non-DRAFT Tax Close for assignments only), and correction receipts. A changed selection invalidates the previous preview. No advance on failure; preserve the selection and explain the recovery action. A completed review is not sealed: correcting an unreversed, non-correction receipt reopens it, subject to the same locks and blocks as the original action.
- Collapse personal, already categorized, totals and receipt history by default (today all four render as non-collapsible sections when present — receipts always, the others only when non-empty). Keep corrections accessible from the receipt. Invoice follow-up drafts (`REVIEW_FREELANCER_ENABLED`, never sends) and the spending/FX panel (`REVIEW_SPENDING_FX_ENABLED`, read-only) already exist behind flags: show invoice follow-up only in context and keep the spending panel out of the decision sequence.
- Support keyboard operation, restore focus on advance/back, announce changed counts, and keep the primary action reachable at 375px without horizontal scrolling.

### C. Make categorization reusable

**Principle: “Apply to these entries” and “Change future imports” are two decisions.** The first must remain just as easy when the owner declines the second.

| What the engine finds for selected entries | What Review offers |
|---|---|
| Same winning rule and eligible category for every entry | “Cleaning suppliers matches 3 of 3 → Cleaning.” Preselect the category, identify the rule, allow override. |
| Partial matches, different winners or different categories | Show counts and let the owner inspect matching entries or select a subset. Never present a unanimous suggestion. |
| Owner chooses a different category | Default to **Just these entries**. Explain what will happen on the next import and offer **Review existing rule**. |
| No winner and a recurring merchant is identifiable | Offer an unchecked **Save for future imports** option. Do not generate rules from vague descriptions, mixed merchants or ambiguous exceptions. |
| Check unavailable or required facts missing | Allow manual categorization. Say the check was unavailable; do not conclude no rule matched. |

**Existing rules.** Check before the owner picks a category and refresh when the selection changes. Use the import engine's active order and first-match semantics (`loadUserRules`, `evaluateRules(…, 'first')`). Verify every selected row and return complete winner and category counts; matched/unmatched counts alone or a sample (today capped at 20) cannot establish unanimity. Evaluate with import-equivalent facts (today's dry-run passes `notes: null`, `tags: []`). Category application does not silently apply a rule's payee or project actions. A rule's project may be **preselected** for property and freelance owners (see *Projects* below); it is applied only through the visible picker and confirmation. Explain payee actions separately when relevant. Name only owned project actions; unverifiable ones are masked in display DTOs while raw values remain bound into server-side hashes and counts.

**Projects (property and freelance only; personal owners see none of this).** Project assignment is part of categorizing and rule making, because a category-only decision or rule leaves entries unassigned and the queue grows as it is worked.

- The category drawer has a Property/Client picker beside the category. One preview and one confirmation cover both; one receipt records both, and reversing it restores the prior category and project together.
- The picker starts empty. **Leave for later** is always allowed, because one merchant may serve several properties. Never guess, and never clear an existing assignment by omission. Say how many already-assigned entries a choice would move.
- When one existing rule wins every selected entry, preselect both its category and its project, editable before apply. Partial or mixed matches preselect neither.
- A chosen project adds the assignment blocks (a non-DRAFT Tax Close account-year) to the category blocks. Blocked entries block the whole confirmation until unchecked.
- A category receipt with a project shows that project before saving a rule, included by default with an explicit opt-out. A grouped assignment offers a rule only for a Property or Client (not Personal or overhead). That rule must include the destination, even when resumed later; the owner can decline it. Equivalence, displacement and preview hashes include the project.

**New rules.** After a successful category apply, or a grouped assignment whose entries share one category and have no winning rule (the rule then sets both category and Property/Client), show the opted-in owner a concise proposed rule:

```text
When description contains “Bright Cleaning”
Set category to Cleaning & maintenance

Future imports · All accounts · Priority 40
3 of 3 selected entries would match.
Also matches 1 entry you excluded.              Inspect
Would replace “General services” on 2 examples.
Its project assignment would no longer apply.

Set Property to 12 Oak Street            (property/freelance, from the receipt)
☑ Also assign future imports to 12 Oak Street

[ Keep one-time change ]   [ Edit ]   [ Save rule ]
```

- Show the actual condition, actions, priority, competing winners, displaced **owned** actions and persistent account scope (future imports apply across all accounts; an `accountName` condition matches the account's current name at import time, so renaming an account can stop it matching). Only owned project actions are named; unverifiable ones are masked in display DTOs while raw values remain bound into server-side hashes and counts. A sampled month or selected account does not limit future application. Never imply an exclusion from today's batch becomes a rule exception.
- If an excluded entry would match, require explicit acknowledgment or a narrower rule. If an equivalent rule exists, link to it instead of creating a duplicate. Route complex edits to Rules with a return path.
- Save only the exact confirmed preview. Re-preview if the rule order, facts or proposed definition changed. Keep a pending offer tied to its receipt so a reload after the category apply does not lose it. A cancelled or failed save leaves the successful transaction change intact. Retry must not duplicate either write.
- Provide separate confirmations and correction paths. Reversing the category receipt does not disable a saved rule; pausing a rule does not undo prior entries. Any other historical changes require a separate reviewed proposal.

### D. Tell the truth about completion

Keep two independent lines in the review, finish dialog and history detail:

| Dimension | Display and behavior |
|---|---|
| Transactions | **N left**, **Later** for deferred, dismissed count when present, or **Imported entries handled**. Dismissed items stay inspectable and do not block a clean finish. |
| Statements | Show selected accounts with evidence, unknown coverage and mismatches. Distinguish source-declared dates, owner attestation and bank reconciliation in details; today's `reconciled` tier merges Tax Close bank reconciliation and owner attestation — show the basis or say it is unavailable. |

When statement-interval coverage is enabled, for each account a known mismatch in any owned close for that account-month takes precedence; Review coverage is account-month evidence across closes, not one close's readiness. Otherwise full-scope evidence means source-declared intervals that cover the scope (one, or several overlapping or back-to-back with no missing day, as card statement cycles are), or every scope month reconciled or owner-attested in Tax Close. Observed first/last dates (or a partial header) alone never establish continuity or a clean finish. With no evidence, show the observed range or **No bank records observed** and offer upload. If statement-interval coverage is off or its checks are unavailable, say **Coverage unverified**; a failed check with coverage on blocks finish. A quiet account with valid full-period evidence does not need a fabricated transaction.

| Condition | Finish action |
|---|---|
| Check truncated, still loading or failed | Block finish. Explain how to narrow scope or retry. |
| Any unresolved/deferred decision, coverage-unverified account (observed-only, partial header, or statement-interval coverage off) or mismatch | **Finish with open items**, listing the reasons and next actions. |
| All decisions handled and full-period evidence (above) for selected accounts, no mismatch | **Finish review**. A covering source-declared interval can finish clean; that is not reconciliation. Never label this tax-ready or reconciled solely on the basis of Review. |

Validate against fresh data on finish. If anything changed, refresh and ask again. Preserve the last reviewed date. In history, show **Last reviewed [date]** until current data is verified; never present a stored completion as a live all-clear. Derive the history-list status from current data as detail does, or show it only with its date; reopening clears the stored completion date, so preserve it before clearing. When a change is detected, show **Changes since review** and prioritize affected work. Show exact added/edited counts only when supported by a reliable comparison. A fingerprint alone cannot identify changed rows.

## 4. Delivery plan and existing building blocks

The [MCP extension proposal](./monthly-review-mcp-extension.md) covers live versus stored status, bounded decision lists and confirmation for potential future writes. Launch keeps the MCP handoff read-only.

| Release | Scope | Exit criterion |
|---|---|---|
| 1 — Trust | Coverage and finish semantics (including quiet accounts with full-period evidence), historical status, date labels, rename after receipt | Sparse and stale reviews cannot appear clean. |
| 2 — Monthly inbox | Scope preview, collapsed context, guided queue, resume and mobile behavior | A first-time owner can reach a decision without configuring 26 accounts. |
| 3 — Rules in Review | Existing-rule suggestions and opt-in save with conflict preview | A confirmed rule works on the next qualifying import. Declining it changes nothing beyond the batch. |
| Follow-up — Change detail | Reliable per-entry comparison, including changes to previously handled rows | Show exact deltas without sending owners through unchanged work. |

Releases 1–3 constitute the launch. Keep the current manual path available if rule evaluation fails.

**Release decisions (2026-12-23):**

- Release to everyone. There is no pilot cohort and no allow-list. `REVIEW_PILOT_ENABLED` stays a default-on emergency kill switch for web review routes; MCP review handoff has its own flag.
- Set `REVIEW_RULES_ENABLED=1` at launch.
- Set `STATEMENT_INTERVAL_COVERAGE_ENABLED=1` at release. Statement headers persist only for imports made while it is on, so earlier imports stay **Coverage unverified** until re-imported.
- Both flags are production changes on Fly, applied only as part of the release.
- Saved review progress (deferred and dismissed items, finished status) may reset once when this ships, because item fingerprints no longer include the bank account name.

- Reuse [Review service](../../src/lib/domain/review-service.ts), [grouping](../../src/lib/domain/review-grouping.ts), [coverage](../../src/lib/domain/observed-coverage.ts) (`src/lib/domain/coverage-tier.ts`, `src/lib/domain/statement-header.ts`, `src/lib/domain/monitor-coverage-summary.ts`) and [the existing drawers](../../src/components/review/), including the flag-gated Stage C surfaces (assignment batches via `REVIEW_BROAD_BATCH_ENABLED`; invoice follow-up drafts; spending/FX panel). Preserve owner scoping, account-scope locks (`lockOwnedAccounts`), stale-preview checks, idempotency, receipts, the 500-entry batch limit and 10,000-record review limit. Archived accounts remain valid review history; only new-activity destinations are barred. Split oversized groups into explicit batches (assignment batches already have a UI; category batches over 500 entries are rejected today and need an explicit batch path). Extend `listReviews`/`ReviewListSchema` with institution and type (today only id/name/currency/archivedAt are selected) to meet §3A.3, and add a dismissed count to the review detail schema/UI (today only `openItems`/`deferred` exist).
- [Category preview](../../src/lib/domain/category-batch.ts) now accepts cross-group selections (one target category, one currency, ≤500 entries) and an opt-in read-only `dryRun` that evaluates active rules first-match over every selected row, but returns only aggregate active/evaluated/matched/unmatched counts and at most 20 samples (no per-winner/per-category breakdown) — only after a target category is chosen, with partial facts (`notes: null`, `tags: []`), and the Review drawer never sends it. Category-batch routes are gated only by `REVIEW_PILOT_ENABLED`, not `REVIEW_BROAD_BATCH_ENABLED` — rollback is a code revert. Extend this into a read-only preselection check with complete per-winner/per-category counts and import-equivalent facts before any category is picked. Reuse the shipped [saved-rule domain and service](./sdd-mcp-saved-rules.md) (validation, precedence, preview-hash and idempotency patterns; `MCP_SAVED_RULES_ENABLED`/`MCP_DIRECT_APPROVAL_ENABLED` gate MCP tool registration only — a Review UI surface should gate on its own Review flag) and shared `loadUserRules`/`evaluateRules` logic. Do not build a parallel rules engine.
- Respect [feature availability](../../src/lib/domain/review-pilot.ts): `REVIEW_PILOT_ENABLED` kill switch; `REVIEW_BROAD_BATCH_ENABLED`, `REVIEW_FREELANCER_ENABLED` and `REVIEW_SPENDING_FX_ENABLED` surfaced as `features.*`; `STATEMENT_INTERVAL_COVERAGE_ENABLED` gates statement-interval tiers inside `getObservedCoverage` (default off — observed-only rows, no tier fields or mismatch detection; statement headers persist only for imports made while it is on, so plan backfill or re-import). MCP flags live in `src/lib/mcp/review-tools.ts` (`MCP_REVIEW_HANDOFF_ENABLED`) and `src/lib/mcp/finance-tools.ts` (`MCP_SAVED_RULES_ENABLED`), not `review-pilot.ts`. Verify statement evidence (`STATEMENT_INTERVAL_COVERAGE_ENABLED`) and saved-rule preview support (`MCP_SAVED_RULES_ENABLED`, not yet wired into Review) before enabling their corresponding claims or actions. Keep status language consistent across the app (`Finished` / `Finished with open items`) and read-only integrations (`IN_PROGRESS` / `COMPLETED*` via `MCP_REVIEW_HANDOFF_ENABLED`), including `list_reviews`, which today returns stored status while `get_review` derives it.
- The [canonical statement evidence status](../proposals/sdd-canonical-evidence-status.md) proposal (unbuilt) is the prerequisite for §3D's evidence distinction: today `reconciled` merges Tax Close bank reconciliation and owner attestation, and Review has no `statementEvidence` breakdown. Monitor and MCP share the same tier vocabulary.

## 5. Acceptance scenarios

| Given / when | Expected result |
|---|---|
| 26 accounts, 8 with activity in the month, 1 additional previously reviewed account now silent and archived | Suggest 9, flag the silent account as **Archived**, disclose 17 outside scope. No checkbox wall. The archived account stays in review history; it can receive uploads only after Restore. |
| Owner changes December to November, then renames the review label after a receipt | November label follows the dates. Rename succeeds without changing scope or losing history. |
| Account archived after an Upload preview was opened for a review | Import stops with “That account is archived. Restore it in Bank Accounts first, or choose a different account — we have not picked a replacement.” (409 `ACCOUNT_ARCHIVED`); no replacement is picked automatically, and review scope is unchanged. |
| Three −$60 charges; owner excludes one | Preview −$120; only two categories change. Remaining row stays actionable. |
| A $1,200 rent preview is switched to deposit, then deferred | Old confirmation is invalid. No payment, deposit or message is created. One deferred decision remains. |
| One item open, one deferred and one dismissed | **N left** counts 1; **Later** shows 1; dismissed shows 1 separately. Deferred still requires **Finish with open items**; dismissed alone does not block a clean finish. |
| One November 30 coffee purchase, no statement | Transactions handled; coverage unverified. Only finish with open items is available. |
| Quiet account with full-period source-declared or attested evidence | Counts as covered without a fabricated transaction; clean finish is available. |
| Statement mismatch plus evidence of a full date range | Mismatch remains visible and links to Tax Close (requires statement-interval coverage). No clean finish. |
| All months owner-attested, none bank-reconciled (or a mix) | Coverage never calls the interval bank-reconciled; once the evidence breakdown ships, show counts summing to the scope months (mismatch > reconciled > owner-attested precedence across overlapping closes). Finish follows the §3D gates only. |
| A new uncategorized entry arrives after finishing | History makes no stale all-clear claim. Opening shows the new work; old decisions remain inspectable. |
| A rule wins 2 of 3 entries, or different rules each win part of the selection (samples capped at 20) | No unanimous preselection from matched counts or samples alone. Show per-rule/per-category winner counts; rechecking a subset updates the suggestion. |
| Rule would also match an excluded row or displace an owned project action | Consequences appear before confirmation, naming only owned project actions; unverifiable targets are masked. Cancelling leaves only the selected category changes. |
| A rule save times out, is retried, then another matching import arrives | One category receipt, one saved rule, expected import category. Unrelated historical rows unchanged. |
| Entry is in a locked period, is split or linked, sits in an active tax allocation (category/assignment actions), or (for assignment actions) belongs to a non-DRAFT Tax Close account-year | Preview blocks the action with its reason before confirmation (category preview also blocks personal lines). No action rewrites protected or sealed evidence. |
| 10,001 records in scope | No misleading completion. Finish is blocked; show a narrower-scope action (a separate review if decisions are already recorded). |
| Concurrent edit during finish | Refresh and retry; no stale completion is saved. |
| Category group over 500 entries | Split into explicit batches of at most 500; each batch previews and applies on its own. A direct request over 500 is rejected with the limit stated. |

## 6. How we'll judge the release

Measure a baseline from existing records. Compare the same owners across comparable months, separately for first-time and returning users. These are proposed targets, not observed results.

- **Primary:** 25% fewer manual category decisions per 100 imported entries by the third comparable month. Count a batch as one decision. Track deferrals, dismissals and excluded accounts alongside it so hiding work cannot look like progress. Measure decision counts from receipts and item states; assignment batches belong in the baseline.
- **Usability:** Median time from opening Review to the first successful decision under 60 seconds for sessions with actionable work (measure review creation to first receipt until client timing exists — there is no analytics primitive today). Verify the flow on phone and desktop.
- **Trust:** Zero false clean finishes in the acceptance scenarios. Monitor corrections, rule pauses and recategorizations after rule-driven imports. Investigate any increase.
- **Instrumentation:** No usage counters are built (decided 2026-12-23). Existing receipts and item states cover decision counts, time from review creation to first decision, and corrections. Scope and queue counts, rule preview outcomes and finish reasons are not measured. Keep raw descriptions, account names, amounts and rule text out of any future product analytics.
