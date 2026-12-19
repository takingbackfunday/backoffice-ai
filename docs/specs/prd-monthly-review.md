# PRD: Monthly Review — fewer decisions next month

**Status:** Proposed · **Date:** 2026-12-19 · **Users:** Personal, freelance and property owners · **Surface:** `/review` and the handoff from Upload

**Product promise:** Show me what needs attention, help me resolve it once, and tell me what I can confidently consider done.

## 1. Why change Review?

The strongest parts of Review are individual decisions. An owner can exclude one charge from a cleaning batch, distinguish rent from a refundable deposit, and see a receipt. The work around those decisions is harder than it needs to be.

In local testing against the current implementation:

- A first-time owner with 26 accounts faced 26 unchecked boxes. Changing December's dates to November still submitted a December label.
- One categorized November 30 purchase yielded zero date gaps and allowed completion for November 1–30. That purchase establishes activity on one day, not coverage of a month.
- After a new uncategorized entry appeared, the list still said **Finished** while the detail showed **In progress**.
- After a receipt existed, even a rename submitted unchanged scope fields and was rejected.
- Upload evaluates saved rules. Review groups similar descriptions or payees, but its category picker doesn't request the existing rule check. Applying a category only changes the selected rows. The same work can recur next month.

**Success looks like:** An owner with 250 transactions can identify the outstanding decisions at a glance, handle recurring merchants in batches, and leave with a specific list of any missing evidence. Next month, rules they chose to save reduce repeat work.

**Out of scope:** A new dashboard, a financial health score, AI-generated explanations, unattended ledger changes, automatic historical recategorization, or replacing reconciliation and approval in Tax Close.

## 2. The experience

### Open directly into the work

Illustrative first visit. Counts below describe decisions, not transactions. Statement issues are separate.

```text
November 2026 ▾                         Edit accounts
248 transactions · 8 accounts · 18 outside this review

12 decisions left
  6 merchant groups · 18 transactions
  3 property assignments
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
☐ Offer to save this for future imports

[ Skip for now ]                 [ Apply to 3 entries ]
```

Unchecking one row updates the preview to **2 entries · −$120.00**. Apply changes those two only. The excluded entry remains in the queue. Show a compact confirmation with **View receipt** and advance after success. If the owner opted into a future rule, show its separate preview before advancing.

### Leave with an accurate summary

```text
November 2026 · 8 selected accounts

Transactions     All imported entries handled
Statements       6 accounts covered · 2 unverified
                 Checking: only Nov 30 activity observed
                 Card: records end Nov 14

[ Add statements ]           [ Finish with open items ]
```

“Handled” means no outstanding decisions for the imported records. It does not imply every row was manually inspected. Show deferred and dismissed counts separately when present. The owner can leave at any point; saved progress survives reload.

## 3. Product requirements

### A. Scope without a setup form

1. Offer **Resume** for an unfinished review, showing dates and account count. If several exist, show the most recently used first and make the others accessible. Never merge scopes automatically.
2. Otherwise default to the previous calendar month. Suggest accounts with activity **plus** accounts from the last comparable monthly review, including those now silent. Show how many are excluded and let the owner inspect them. Never treat missing data as proof an account is dormant.
3. Keep month, searchable account selection, select all/clear and custom dates under the date and account controls. Generate the label from dates unless explicitly renamed. A custom period must not shift the next monthly default.
4. Preview scope and counts without creating a saved review on page load. Start on explicit action; reuse an exact existing scope where appropriate. If there are no records, offer **Import transactions** and **Choose another month**. Never celebrate an empty month.
5. From Upload, preserve the imported account and actual date range. Label that limited scope clearly. Never silently widen it to a whole month or to other accounts.
6. After a recorded decision, allow a label-only edit. Replace the locked scope editor with **Start a separate review** and explain why. Keep prior receipts attached to the original scope.

### B. One queue, one primary action

- Count each actionable group or exception once. Show affected transaction counts alongside groups. Count deferred items as **Later**, never twice in the remaining count. A dismissal is explicit, visible in history and reversible.
- Default order: possible duplicates, rent/deposit decisions, category groups, individual exceptions, then outstanding assignments. Within a type, use oldest date then stable ID. A possible repeat on a rent candidate must be visible before recording payment.
- Recompute after each confirmed action. Categorizing a transaction can expose an outstanding property assignment. Use “N left” rather than a fixed denominator that becomes misleading.
- **Skip for now** defers without applying. **Back** exits the drawer without a decision. When only deferred items remain, offer **Review later items** or **Finish with open items**. Never loop automatically through skipped work.
- Retain rent/deposit comparison, explicit deposit confirmation, eligible assignment controls, locked-period protections and correction receipts. A changed selection invalidates the previous preview. No advance on failure; preserve the selection and explain the recovery action.
- Collapse personal, already categorized, totals and receipt history by default. Keep corrections accessible from the receipt. Show invoice follow-up only in context. Keep unrelated spending analysis out of the decision sequence.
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

**Existing rules.** Check before the owner picks a category and refresh when the selection changes. Use the import engine's active order and first-match semantics. Verify every selected row; a sample cannot establish unanimity. Category application does not silently apply a rule's payee or project actions. Explain those separately when relevant.

**New rules.** After a successful category apply, show the opted-in owner a concise proposed rule:

```text
When description contains “Bright Cleaning”
Set category to Cleaning & maintenance

Future imports · All accounts · Priority 40
3 of 3 selected entries would match.
Also matches 1 entry you excluded.              Inspect
Would replace “General services” on 2 examples.
Its project assignment would no longer apply.

[ Keep one-time change ]   [ Edit ]   [ Save rule ]
```

- Show the actual condition, actions, priority, competing winners, displaced actions and persistent account scope. A sampled month or selected account does not limit future application. Never imply an exclusion from today's batch becomes a rule exception.
- If an excluded entry would match, require explicit acknowledgment or a narrower rule. If an equivalent rule exists, link to it instead of creating a duplicate. Route complex edits to Rules with a return path.
- Save only the exact confirmed preview. Re-preview if the rule order, facts or proposed definition changed. A cancelled or failed save leaves the successful transaction change intact. Retry must not duplicate either write.
- Provide separate confirmations and correction paths. Reversing the category receipt does not disable a saved rule; pausing a rule does not undo prior entries. Any other historical changes require a separate reviewed proposal.

### D. Tell the truth about completion

Keep two independent lines in the review, finish dialog and history detail:

| Dimension | Display and behavior |
|---|---|
| Transactions | **N left**, **N deferred**, or **Imported entries handled**. Dismissed items stay inspectable. |
| Statements | Show selected accounts with evidence, unknown coverage and mismatches. Distinguish source-declared dates, owner attestation and actual reconciliation in details. |

For each account, a known mismatch takes precedence. Otherwise use evidence covering the full scope. Observed first/last dates alone never establish continuity. With no evidence, show the observed range or **No records observed** and offer upload. If evidence checks are unavailable, say **Coverage unverified**. A quiet account with valid full-period evidence does not need a fabricated transaction.

| Condition | Finish action |
|---|---|
| Check truncated, still loading or failed | Block finish. Explain how to narrow scope or retry. |
| Any unresolved/deferred decision, unverified account or mismatch | **Finish with open items**, listing the reasons and next actions. |
| All decisions handled and full-period evidence for selected accounts, no mismatch | **Finish review**. Never label this tax-ready or reconciled solely on the basis of Review. |

Validate against fresh data on finish. If anything changed, refresh and ask again. Preserve the last reviewed date. In history, show **Last reviewed [date]** until current data is verified; never present a stored completion as a live all-clear. When a change is detected, show **Changes since review** and prioritize affected work. Show exact added/edited counts only when supported by a reliable comparison. A fingerprint alone cannot identify changed rows.

## 4. Delivery plan and existing building blocks

| Release | Scope | Exit criterion |
|---|---|---|
| 1 — Trust | Coverage and finish semantics, historical status, date labels, rename after receipt | Sparse and stale reviews cannot appear clean. |
| 2 — Monthly inbox | Scope preview, collapsed context, guided queue, resume and mobile behavior | A first-time owner can reach a decision without configuring 26 accounts. |
| 3 — Rules in Review | Existing-rule suggestions and opt-in save with conflict preview | A confirmed rule works on the next qualifying import. Declining it changes nothing beyond the batch. |
| Follow-up — Change detail | Reliable per-entry comparison, including changes to previously handled rows | Show exact deltas without sending owners through unchanged work. |

Releases 1–3 constitute the proposed launch. Ship incrementally to a pilot. Keep the current manual path available if rule evaluation fails.

- Reuse [Review service](../../src/lib/domain/review-service.ts), [grouping](../../src/lib/domain/review-grouping.ts), [coverage](../../src/lib/domain/observed-coverage.ts) and [the existing drawers](../../src/components/review/). Preserve owner scoping, stale-preview checks, idempotency, receipts, the 500-entry batch limit and 10,000-record review limit. Split oversized groups into explicit batches.
- [Category preview](../../src/lib/domain/category-batch.ts) currently requires a target category and returns sampled rule details. Add a read-only preselection check with complete winner counts and import-equivalent facts. Reuse the [saved-rule design](./sdd-mcp-saved-rules.md) and shared domain logic. Do not build a parallel rules engine.
- Respect [feature availability](../../src/lib/domain/review-pilot.ts). Verify statement evidence and saved-rule preview support before enabling their corresponding claims or actions. Keep Review status language consistent across the app and read-only integrations.

## 5. Acceptance scenarios

| Given / when | Expected result |
|---|---|
| 26 accounts, 8 active, 1 additional previously reviewed account now silent | Suggest 9, flag the silent account, disclose 17 outside scope. No checkbox wall. |
| Owner changes December to November, then renames after a receipt | November label follows the dates. Rename succeeds without changing scope or losing history. |
| Three −$60 charges; owner excludes one | Preview −$120; only two categories change. Remaining row stays actionable. |
| A $1,200 rent preview is switched to deposit, then deferred | Old confirmation is invalid. No payment, deposit or message is created. One deferred decision remains. |
| One November 30 coffee purchase, no statement | Transactions handled; coverage unverified. Only finish with open items is available. |
| Statement mismatch plus evidence of a full date range | Mismatch remains visible and links to Tax Close. No clean finish. |
| A new uncategorized entry arrives after finishing | History makes no stale all-clear claim. Opening shows the new work; old decisions remain inspectable. |
| A rule wins 2 of 3 entries, or winners differ beyond the returned sample | No unanimous preselection. Rechecking a subset updates the suggestion. |
| Rule would also match an excluded row or displace a project action | Consequences appear before confirmation. Cancelling leaves only the selected category changes. |
| A rule save times out, is retried, then another matching import arrives | One category receipt, one saved rule, expected import category. Unrelated historical rows unchanged. |
| 10,001 records or a concurrent edit during finish | No misleading completion. Show a narrower-scope or refresh action respectively. |

## 6. How we'll judge the pilot

Measure a baseline before rollout. Compare the same owners across comparable months, separately for first-time and returning users. These are proposed targets, not observed results.

- **Primary:** 25% fewer manual category decisions per 100 imported entries by the third comparable month. Count a batch as one decision. Track deferrals, dismissals and excluded accounts alongside it so hiding work cannot look like progress.
- **Usability:** Median time from opening Review to the first successful decision under 60 seconds for sessions with actionable work. Verify the flow on phone and desktop.
- **Trust:** Zero false clean finishes in the acceptance scenarios. Monitor corrections, rule pauses and recategorizations after rule-driven imports. Investigate any increase before expanding rollout.
- **Instrumentation:** Record scope counts, queue counts, decision type, elapsed time, rule preview/save outcomes, finish reasons and subsequent corrections. Keep raw descriptions, account names, amounts and rule text out of product analytics.
