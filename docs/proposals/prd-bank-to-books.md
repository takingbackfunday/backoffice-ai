# PRD: From bank activity to books an owner can explain

**Product requirements · 26 December 2026 · Bank access amendment 29 December 2026 · Owner-facing web app**

This document owns outcomes and acceptance scenarios. Use [status](../bank-to-books/STATUS.md) for what exists and the [roadmap](../bank-to-books/ROADMAP.md) for gaps. The original priority labels, first-increment recommendation and §10 review exercise are planning context, not a current sequence or authorization.

**Bank access amendment · 29 Dec.** §5 governs product outcomes. The [bank connections SDD](sdd-bank-connections-actual-port.md) governs feed design, tests and release gates. It supersedes the earlier no-code trial, provider choices and sequencing in [Increment 1](sdd-bank-to-books.md). [Increment 2](sdd-bank-to-books-increment-2.md) governs CSV evidence. A successful import, a successful refresh and a verified statement are three different results.

**Product promise:** Bring in a month of bank activity once, explain exceptions without doing the same work twice, and show an accountant exactly what supports the numbers.

## Scope at a glance

Keep changes that prevent a material error, remove work repeated across accounts or months, or complete the path from source to evidence. A feature useful to only one business type must solve a concrete settlement problem. Cut the long tail of alternative providers, new product lines and general-purpose editors. These are independent decisions, **not one large release**.

| Priority | Decision | Useful stopping point | Dependency |
|---|---|---|---|
| P0 · Correctness | **C1–C3** trustworthy receipt links, safe deletion, transfer remainders | Fix each reproduced failure separately. | No redesign required. |
| P0 · Foundation | **I1–I2** safe overlapping imports; **M1–M5** account-month evidence | An upload-only owner can explain a month, even without Tax Close. | Can progress in parallel; C1 before relying on automatic receipt matches. |
| P1 · Bank access | **B1–B2** owner-authorized, read-only connections | SimpleFIN Bridge and Enable Banking. Private pilot A: own accounts. B: one invited UK owner if eligible. | Per provider and participant: permission, I1–I2, isolation and recovery before live import. |
| P1 · Repeated work | **R1–R3** saved views, transfer review, Payee and rule previews. **Backlog: R4–R5** Rules Health and Payee rules in Monthly Review. | Fewer searches and repeated corrections next month. | R2 depends on a safe movement scope; C3 before downstream reporting. |
| P1 · Proof | **H1–H2** trace a result and preserve a handoff | Owner can explain a figure and reproduce what was handed over. | Use the same evidence and classification rules as M and C. No bank feed required. |
| Conditional · Settlement | **S1 or S2** vendor instalments or net invoice deposits | One demonstrated business payment pattern reconciles end to end. | Select by frequency and cost of errors in the pilot; neither blocks the shared work. |

**Original first-increment proposal (historical):** reproduce C1–C3; establish the import replay cases; connect an existing account, its month and its exact supporting evidence. The owner chose in-place screens and waived the walkthrough. Establish coverage bank by bank.

## 1. The owner’s job

> “I already uploaded November. If I connect my bank, will I get duplicates? Why is there a difference? Can I show my accountant the receipt behind this charge?”

Start with an owner who imports bank or card statements and prepares their own records, often for a rental property or client. They may have no Tax Close, no bank feed and no accountant login. Today they can inspect transactions, check statement coverage in Monthly Review and compare statement lines in Tax Close. Moving between those places can lose the exact account, month or document. A recent upload, a finished review and a bank reconciliation answer three different questions.

**Product bet:** The biggest savings are at the boundaries between obtaining transactions, checking them, correcting them and explaining them later. Measure the time spent in each before assuming which is the bottleneck. No time savings or live bank compatibility have been established.

| Borrow | Smallest useful application | Leave out of this decision |
|---|---|---|
| [Actual’s reconciliation workflow](https://actualbudget.org/docs/accounts/reconciliation/) | See what differs while looking at the entries. | A second reconciliation system or an adjustment to force a zero. |
| [Wave’s handling of competing matches](https://support.waveapps.com/hc/en-us/articles/4988928647188) | Leave uncertain evidence for the owner to choose. | Automatically posting expenses from scans. |
| [Actual’s import matching](https://github.com/actualbudget/actual/blob/v26.12.0/packages/loot-core/src/server/accounts/sync.ts#L890-L954) | Prefer stable source identity, then review uncertain matches. | Silent amount-only merges. |
| [Wave’s report drill-down](https://support.waveapps.com/hc/en-us/articles/44469817056916) | Follow a reported figure to the bank entries and evidence. | Redesigning every report or introducing general ledger accounting. |

## 2. Understand one account-month (M)

One owner, one existing account, one calendar month, in the account’s currency. Start from **Bank Accounts** or the account’s **Statements** row in an existing Monthly Review. Keep the existing account-name shortcut to all transactions. The experience may fit inside existing screens; a new destination is not a requirement.

**Example — November, before the missing debit is imported**

```text
Checking · Example Bank · EUR · …4821             November 2026
Last import: 3 Dec                Statement: 1–30 Nov

The ledger is €50 higher than the statement.
Statement activity +€150  ·  Ledger activity +€200
One statement debit is missing from the ledger: 18 Nov, −€50.

Review unmatched line    View month's entries    Add file
```

Here the statement opens at €1,000, lists +€200 and −€50, and closes at €1,150. The ledger contains only +€200. The statement balances internally. The €50 is an activity difference, not a live bank balance. Without independent statement lines, the owner instead sees **“Entries imported. Bank comparison unavailable”** and the reason.

### Required outcomes

| ID | Owner must be able to… | Product rule |
|---|---|---|
| M1 | Identify the exact account, month, currency, last import and observed activity. | Show a distinguishing reference for lookalike accounts. Count and total the full month, not the visible page. Count a split bank entry once. Never label net movement as a balance. |
| M2 | Tell what evidence exists and what it proves. | Show declared dates separately from observed dates and the basis of any verification. Use the evidence rules below. The view remains useful with only uploaded transactions. |
| M3 | Explain an existing statement discrepancy. | For an eligible period, show statement-only lines, unexplained ledger-only entries and documented timing items separately. Distinguish a statement that fails its own balance check from a ledger mismatch. Open the exact affected entry or period, even when the net difference is zero. |
| M4 | Follow the next action and return without rebuilding the search. | Offer the applicable existing action: inspect entries, add a file to this account, review the selected statement period, or inspect attached receipts. Return to the same account, month and originating review, with refreshed evidence. Report cancellation, failure or changes instead of implying success. |
| M5 | Inspect the evidence for a particular charge. | One attachment opens that receipt; several offer only that entry’s receipts. No attachment means “No receipt linked,” not “Missing required evidence.” A receipt does not establish bank reconciliation. |

**No new financial decisions on open.** Opening the view creates no review, close, attestation, ledger entry or lock. Upload and corrections retain their existing previews, confirmations, permissions and period protections. Do not create a new completion state. Show the source and as-of date of each comparison; when freshness cannot be established, label the last known result and ask for a recheck.

**M3 and §4:** [Increment 1 §5](sdd-bank-to-books.md) explains existing Tax Close periods. Without a close, [Increment 2 §§5–8](sdd-bank-to-books-increment-2.md) can explain differences against eligible captured CSVs. A ledger-only upload, unsupported format or provider refresh cannot supply missing statement lines.

### What the evidence permits us to say

| Available evidence | Show | Do not infer |
|---|---|---|
| Entries only, or none | Observed dates and count, or “No entries found”; statement coverage unknown. | First/last activity proves full coverage, or an empty month means no activity. |
| Dated import header | The declared interval and any known gap. A partial or off-cycle statement shows its actual dates. | The bank lines match, or one off-cycle statement covers an entire calendar month. |
| Owner attestation only | “Owner-attested” when known. | “Bank-reconciled,” including for a zero-activity month. |
| Legacy combined coverage, unavailable detail or disabled feature | State exactly what is known; show “Basis unavailable” where appropriate. | A zero difference, a successful check or a prompt to upload again solely because a feature is unavailable. |
| Current, eligible bank comparison | Show its result, unmatched items and documented explanations. Reserve “Bank-reconciled” for a currently verified period with no unresolved checks. | A net tie, an old result after an edit, or a finished Monthly Review is sufficient. |
| Conflicting or overlapping closes | Surface any known mismatch. Identify the periods and require a choice before showing close-specific figures or actions. | Combine totals or silently select a close. |

If the account is archived, keep history available and explain how to restore before importing. Invalid or inaccessible links must never open another account or an unfiltered list. While loading or after a failed refresh, do not display a prior account’s figures or a stale success. Make the next action keyboard accessible and state the result in text.

## 3. Three separate correctness decisions

These are source-review findings at `b0bebee`, not observed customer incidents. Reproduce each before accepting it. They do **not** need to ship as one release. Only the receipt safeguard is a dependency for presenting automatic links as reliable evidence. A read-only pilot can label existing links as attachments without certifying them.

| ID | Risk and evidence | Required demonstration if accepted |
|---|---|---|
| C1 · Receipt matching | The [automatic matcher](../../src/lib/receipt-matching.ts) takes the first qualifying absolute amount, checks dates only when present and does not compare currencies. | For a €63 expense receipt, exclude a €63 credit and £63 debit. Two €63 debits, two competing receipts, or missing date/currency require review. Auto-link only a unique, compatible pair in both directions. Never replace an existing link on retry or concurrent owner action. Leave historical links untouched. |
| C2 · Bulk deletion | The [selection handler](../../src/components/transactions/hooks/use-bulk-select.ts) issues separate requests and discards individual failures; [linked entries can be refused](../../src/app/api/transactions/%5Bid%5D/route.ts). | Select three entries. Link the middle one to a bill after confirmation opens. Delete none, identify the blocker and preserve the selection. On success show the exact count. A lost response must not present an unknown result as success or repeat a destructive action. Full undo is separate. |
| C3 · Partial transfers | [Tax Close tests](../../src/lib/tax-close/report.test.ts) preserve the remainder. The [statement loader](../../src/lib/financial-statements/load.ts) passes the movement type to [classification](../../src/lib/financial-statements/classify.ts), which can treat the whole entry as a transfer. | For −€110 paired with +€100, exclude only €100 on each side. Show −€10 unresolved unless separately supported. A second opposite €10 remainder must not hide either one. Both reports agree; the original purchase counts once. Preserve previously issued snapshots. |

## 4. Acceptance scenarios for the owner workflow

| ID | Demonstration | Pass condition |
|---|---|---|
| A1 · Everyday upload | No Tax Close. Two accounts named Checking. Upload a November file in December, then revisit November. | Correct account and dates; no invented balance or verification. The owner can see the month’s activity and open the exact attachment without starting a close. |
| A2 · Resolve a mismatch | Use the €50 example. Add the missing debit through an overlapping file. Return and run the existing comparison. | Preview identifies the existing +€200 and one new −€50. Activity becomes +€150. Only a successful comparison changes the verification claim. Repeating the complete file adds nothing. |
| A3 · False zero | Statement +€500/−€200; ledger +€800/−€500. Then try a ledger-only entry fully explained by an accepted timing item. | First case shows €0 net difference **and** unmatched lines; never a pass. Second case shows the timing explanation once and agrees with the existing reconciliation result. |
| A4 · Evidence limits | Repeat with an attested empty month, a partial header, a disabled coverage feature and overlapping closes, one mismatched. | Each follows the table above. No automatic close creation, changed completion policy or combined totals. |
| A5 · Scope and recovery | Use 201 entries, including a split, two genuine identical purchases and a month-end entry. Change pages, open a receipt, go back, then simulate an interrupted refresh. | Full-month count and signed total stay correct, both purchases survive, no date drift, prior context is recoverable, failure is visible. |
| A6 · Boundaries | Archive the account or lock the period in a second tab; try another owner’s account, period and receipt links. | History remains readable where authorized. Disallowed changes fail safely. No unrelated records, broadened scope or silent fallback. |

## 5. Import once, by file or connection (I, B)

The [existing file importer](../../src/lib/dedup.ts) distinguishes repeated identical rows and remembers original hashes after user edits. Preserve those protections. A feed may give the same purchase a different description, date or identifier. The [current transaction model](../../prisma/schema.prisma) has no dedicated bank transaction identity.

**I1 · Explain the preview.** For each source show the destination account, currency, dates actually returned, new entries, known repeats, possible matches and rejected or blocked rows. Every input row gets one outcome. Show the original bank text beside the existing entry and explain the suggested match. Strong source identity is scoped to the owner, provider and external account. Conflicting facts or uncertain identity require a decision; similar amounts alone never justify discarding a row.

**I2 · Preserve the owner’s work.** Keep both genuine repeats. Keep categories, project splits, notes, links and prior corrections on a matched entry. Recheck changed or locked rows before commit; a retry must not repeat a committed import. Show what actually changed. A refund is a separate event. Identifying an overlap does not authorize editing a previous period.

**B1 · Adapt two providers, verify each bank.** Adapt selected protocol and normalization logic from Actual Budget v26.12.0. Build hosted authorization, secure storage, fetching and review in Backoffice. Compare setup effort, posting quality, renewal burden and cost with file import. An Actual client trial and a Browser Use benchmark are no longer prerequisites. Keep the attended file worker independent. No Lunch Flow, public sign-up for feeds or automatic expansion of the pilot.

| Private pilot target, not a coverage claim | Owner action | Candidate route |
|---|---|---|
| A · Own account, Chase US (USD) | Supply a one-time setup token for this connection | [SimpleFIN Bridge](https://bridge.simplefin.org/info/developers), US only |
| A · Own account, N26 Germany (EUR) | Select the bank and authorize access directly with it | [Enable Banking](https://enablebanking.com/docs/api/linked-accounts/), own linked account if eligible |
| B · One invited UK owner after A | Sign in separately and authorize their own account | Enable Banking, conditional on read access and permission. Confirm Monzo or Revolut, servicing country, account type and currency first. |

For each bank, compare a complete closed statement and a subsequent refresh. Record supported account types, oldest obtainable date, missing/extra postings, balance timestamp if supplied, consent renewal and cost. A bank directory listing or demo token is insufficient. Report results separately and retain file import wherever coverage is unverified.

**B2 · Owner-controlled refresh.** The pilot owner connects their own bank through the provider and selects which account to share. Backoffice never asks for the bank login. Explicitly match the external account to an active local account. Reject currency conflicts. Support **Refresh now**, consent expiry, disconnect and reconnect. Import posted entries through I1–I2, with the owner reviewing before commit. Distinguish last successful fetch, last committed import and statement coverage. A failed or incomplete fetch must not appear current or commit a partial result. Disconnect stops Backoffice access; explain any separate provider revocation step. Local history and manual imports remain. Keep connection secrets out of shared links, logs and exports.

From **Bank Accounts**, choose the destination or create it through the existing account flow first. Only an owner request starts a refresh. Show the bank-reported balance, currency and last successful balance refresh separately from the ledger; show unavailable when missing. Never create an opening entry or adjust the ledger to match. Neither the feed nor its window or balance supplies statement evidence, a coverage interval, an automatic pass or reconciliation.

On disconnect remove local credentials and active links, preserve imported entries and minimal duplicate-prevention history. Ask before restoring a deleted transaction that reappears. Warn and explicitly erase provider history on otherwise permitted permanent account deletion. Keep existing deletion restrictions.

**Credential boundary:** One Backoffice-operated, validated Enable Banking signer authenticates the application only. Never accept owner-uploaded keys. Isolate each owner’s consent, session, discovered accounts and operations by connection. Each SimpleFIN credential belongs to one connection. No global owner token, cross-owner fallback or silent replacement. Read-only account information only.

| Check | Pass condition |
|---|---|
| I · Replay across sources | Upload November with two identical purchases, edit and split one, then preview an overlapping feed with a changed memo and a refund. Resolve uncertainty once. Both purchases survive, the refund appears once, the split survives and a repeat adds zero rows. Prove this on another refresh and a lost-response retry. Reverse the order: flag changed-text CSV overlap before posting; a confirmed match adds zero, a confirmed distinct purchase adds one. |
| B · Regional coverage | Run the closed-statement, replay and refresh checks independently for each eligible target above. No unexplained missing or extra postings. Equal source IDs across accounts or services never merge. Report unsupported or blocked tests as unverified. Passing A cannot establish B; a blocked B does not invalidate A. |
| B · Isolation | Use synthetic credentials for two SimpleFIN service namespaces, two connections at one service and two owners under one Enable Banking application. Revoking a token or consent affects only that connection. Neither owner can see or act on the other’s records. A signer outage can affect all Enable Banking owners; deny affected calls without remapping or affecting SimpleFIN. |
| B · Recover without damage | Interrupt the last page, revoke consent, then reconnect the same account. No partial commit, false fresh status or duplicate history. The owner can still upload. A different account with the same name cannot inherit the connection. Also test an interrupted SimpleFIN response, changed account identifier and a late result after disconnect. |

**Private evaluation boundary:** Local fixtures require no live accounts. Before each live step record a written basis for the actual use (provider, participant, territory, onboarding, consent, storage, erasure, revocation, quotas and cost). Check SimpleFIN terms separately. For [Enable Banking](https://enablebanking.com/terms) verify that the Control Panel user owns and linked the account and the restricted evaluation terms apply. Resolve unclear terms with the provider in writing. Before B require explicit written Enable Banking confirmation for the other owner under the shared application and any required agreement. An invitation or bank consent alone is insufficient. No contract, production onboarding or live access is authorized here.

## 6. Remove repeat work (R)

| ID | Owner outcome | Acceptance example |
|---|---|---|
| R1 · Save and reopen a view | Name a current transaction search, see its active conditions and full-result totals by currency, and reopen it without rebuilding filters. Use existing filters first. | “Last month · Unassigned” rolls forward; “November 2026” stays fixed. For a €100 split €30 to A and €70 to B, filtering A shows €30. Category and project must match the same line. Changing pages never changes totals. Missing scope never widens a view. |
| R2 · Review a transfer where found | Show both existing entries, accounts, dates and amounts together. Start with exact opposite, same-currency, unsplit pairs. Require confirmation. Use existing close-specific decisions only in their valid scope; if none applies, show a candidate without changing reports. | A €500 purchase plus payment of the card contributes €500 expense once. A merchant refund and unrelated equal debit stay separate. Missing, multiple or split counterparts are left for review. No invented entry, automatic cross-close match or historical rewrite. |
| R3 · Correct a merchant once | Keep the imported Description editable and unchanged by Payee assignment. Show the effect of a future rule against competing rules before saving. Distinguish matching a condition, winning priority and changing an action. | Two Adobe variants can resolve to one Payee. “18 match, 12 win, 6 covered by earlier rules” identifies the competing rule and affected fields. A date filter limits the preview only. Saving changes zero historical rows. A changed priority requires a refreshed preview. |

Reuse [split-aware ledger lines](../../src/lib/ledger/ledger-lines.ts), [existing transfer proposals](../../src/lib/tax-close/movements.ts) and [priority-aware simulation](../../src/lib/mcp/saved-rule-simulation.ts). Check the [Monthly Review PRD](../specs/prd-monthly-review.md) and live availability before adding another rule prompt. A new rule language, merchant-learning model and global undo stack are not required.

### Rules backlog

**30 December 2026 · Planned, independently deliverable.** [Design and verification](sdd-bank-to-books.md#8-rules-backlog). These extend R3 without changing the current release scope.

**R4 · Rules → Rules Health.** “Which rules deserve my attention, and what would happen if I changed one?” Choose accounts and dates, see how many entries were checked and inspect examples behind each finding. Show the most consequential differences first.

| Finding | What the owner should see |
|---|---|
| Overlap | Two rules match the same entry. Name the winner, explain the order and show which actions differ. A shared priority alone is not an overlap. |
| Possible redundancy | Two rules cover the same examples with the same actions. Show what would take over if one were paused. A different Payee or project matters even if the category agrees. |
| Ineffective in this sample | Separate “no matches” from “matched 12, won 0.” Identify the rules that won instead, or explain when a condition needs a Payee unavailable on import. |
| Missing automation | A Payee repeatedly assigned in the ledger would not be assigned on a fresh import. Show the descriptions and counts and offer a future-rule preview. |
| Possibly too broad | “Star” matches both “Star Coffee” and “Star Hardware.” Show both merchants so the owner can decide whether to narrow the condition. |

Opening a finding changes nothing. The owner can inspect a rule, preview an edit or pause, or leave it alone. Never infer that a rule is globally unused, merge rules automatically or change historical entries.

**R5 · Monthly Review → Make Payee rule.** “Let me fix the next import while I’m reviewing this month.” In an eligible Review offer, choose one existing Payee and group multiple Description variants without leaving Review. Show the same priority, competing rules and future impact as Transactions. Keep any category or project choice visible and separate from the one-time correction.

**Acceptance:** After categorizing two entries, choose “Bright Cleaning” and “BC*Services” for the same Payee. If a third, excluded entry also matches, show it and require acknowledgment or narrower text. Saving affects future imports across accounts only. Cancelling or retrying keeps the completed correction and the owner’s place in Review. An equivalent rule opens for inspection instead of creating a duplicate.

## 7. Prove a figure and preserve the handoff (H)

**H1 · Start with one cash-basis expense category.** From the [income statement](../../src/components/financial-statements/income-statement-table.tsx), open the exact contributing amounts, then their transaction and linked receipt, bill or work order where available. Keep report scope, currency, reporting basis and revision visible. Distinguish a full bank entry from its contribution. Use report classifications rather than a loose text search. If details cannot be recovered for an old snapshot, say so; never substitute live data.

**H2 · Extend the owner’s existing [accountant workbook](../../src/lib/mcp/finance-report.ts).** Preview dates, selected accounts, project scope, totals by currency, unresolved items, coverage and an evidence index. Let the owner save the reviewed version for their own download. Show exactly what is included and what is withheld. Changes after preview require a fresh preview or the unchanged saved version. A correction produces a distinct version; never overwrite a prior handoff. This is supporting material, not approval, filing readiness or a new tax close.

- **Scope check:** One £100 debit split £70 business and £30 personal contributes £70 of spending to a business-only view. The exported business details must not reveal the excluded line, unrelated notes or a shared document without explicit review. Flag unassigned amounts separately. Count two receipts on the parent once each, not once per split. Start with a document index, not a ZIP or external sharing.
- **Trace check:** A €900 repairs figure must open contributing lines totalling €900. A legacy and current category with the same name remain distinguishable. Show a categorized transfer separately from a verified pair. Explain any difference between a raw workbook total and a classified report.
- **Coverage check:** An empty project result in February does not establish an empty bank month. Distinguish selected lines from account-level evidence, archived history from active destinations, and attestation from bank reconciliation. A reader cannot inspect out-of-scope activity through the coverage notes.
- **Version check:** After changing a charge, version 1 still shows the reviewed figures; version 2 identifies its scope and revision. Neither changes a locked period, issued statement or approved close. The owner distributes the file; no automatic sending or collaborator access.

## 8. Keep only consequential business-payment gaps (S)

Choose the more frequent demonstrated blocker for the initial audience. These are alternatives for the first business-specific increment, not prerequisites for banking.

- **S1 · Property owner:** A [contractor bill](../../src/app/api/bills/route.ts) for €900 paid in €300 and €600 instalments shows €600 then €0 outstanding. Both bank entries remain linked to one bill and property. The bill itself creates no third expense. Require an explicit bill currency; preserve unknown legacy amounts without guessing. A reversed payment restores the amount outstanding.
- **S2 · Freelancer:** A [€1,000 invoice payment](../../src/app/api/projects/%5Bid%5D/invoices/%5BinvoiceId%5D/payments/route.ts) supported by processor evidence can explain a €970 deposit and €30 fee. The invoice is fully paid, the fee counted once and the bank entry unchanged. Without evidence the difference stays unresolved. Do not silently relax ordinary exact payment matching.

Both must preserve [cash-row exclusivity](../../src/lib/cash-row-exclusivity.ts), existing protections on linked records, and the distinction between recording a payment and moving money. Defer combined payouts across invoices, FX settlements and hosted checkout.

## 9. Measure value and stop expanding

**29 Dec amendment:** The owner waived the walkthrough for planning. The exercises below describe how to measure value, not results or a prerequisite for adapter design. B still requires I1–I2 before live import. Finishing an owner-requested refresh is not unattended sync.

**Baseline:** Compare today’s workflow with two paper walkthroughs: (a) better links and labels in existing screens, (b) M1–M5 with account-month context. Use equivalent example months. Include one with no close and one with statement lines. Time obtaining bank records separately from reviewing them. Find a charge’s receipt, explain a mismatch, and trace a figure for handoff. Count repeated searches, repeated merchant corrections and unanswered preparer questions.

**Proposed decision rule, not measured results:** Aim for 30% less median hands-on time for the same month-to-handoff tasks. Use paired exercises in alternating order; report sample size and individual failures. Compare the second month after saved views and approved rules. Require zero false reconciliation claims, wrong automatic links, lost genuine transactions, duplicate replay entries, partial destructive actions or out-of-scope disclosures in the acceptance cases. Speed cannot offset an integrity failure.

If links alone perform comparably, skip the new screen. If obtaining records takes the most time, prioritize B after I. If repeated corrections dominate, prioritize R. If the preparer can already reproduce the figures, narrow H to the unresolved gap. If neither settlement case is common, defer both.

**Outside the product direction:** budgeting, cash-flow forecasting and recurring transactions. **Long tail excluded from this proposal:** separate custom integrations for each bank, unattended sync, pending items, additional file-format catalogs, general backup/restore, collaboration portals, multiple legal entities, payroll, a local-first rewrite, double-entry or accrual conversion and jurisdiction-specific tax expansion. No new agent approval flow or assistant-only workflow is proposed.

## 10. Original review brief (historical)

These questions preserve the rationale for the original review. They are not a standing task. Resume through the [project guide](../bank-to-books/README.md).

For bank access, review the [provider work packages and tests](sdd-bank-connections-actual-port.md) against §5. Keep implementation approval separate.

1. **Check for duplication first.** Compare [Bank Accounts](../specs/prd-bank-account-management.md), [the Review coverage card](../../src/components/review/review-coverage-card.tsx), [coverage resolution](../../src/lib/domain/observed-coverage.ts), [current labels](../../src/lib/domain/coverage-tier.ts) and the [proposed evidence design](sdd-canonical-evidence-status.md). The legacy `reconciled` coverage tier includes owner attestation. Verify current source and flags; a proposal is not proof of deployment.
2. **Test the smallest alternative.** Can better account-scoped links, exact [receipt navigation](../../src/components/transactions/rows/transaction-row.tsx) and clearer evidence labels deliver the outcome? Check what [period detail](../../src/lib/tax-close/service.ts) and [reconciliation](../../src/lib/tax-close/reconcile.ts) can safely show without mutating state. If a user without a close gains little, narrow or reject the view.
3. **Challenge the expensive assumptions.** Check whether source identity survives relinking, whether an early transfer decision can safely affect more than one close, and whether frozen handoff detail can be reproduced without exposing personal data. Check feature gates, historical compatibility and active web/MCP contracts. Do not assume a successful provider test or customer demand.
4. **Return a verdict per group:** accept, narrow, defer or reject C, I, M, B, R, H and S. Identify existing coverage, value, relative effort, dependencies, counterevidence and the smallest release worth shipping. Record which hypotheses need owner input or pilot evidence. Keep independent fixes separable.
5. **Only if justified**, write an SDD for the accepted next increment, mapping its IDs to verification and release criteria. Document why other work can wait. If no increment is justified, stop with the review. Do not build, migrate or deploy.
