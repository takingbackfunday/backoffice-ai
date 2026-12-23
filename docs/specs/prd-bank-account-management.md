# PRD: Bank account management

**Proposed · 2026-12-23 · Owner-facing web app** · [Technical design](./sdd-bank-account-management.md)

## The decision

Let an owner correct a name, put an account away, or permanently remove a setup mistake from **Bank Accounts**. The deciding question is whether anything depends on the account. A zero balance or an empty transaction list is not enough.

**Archive changes where I can add activity. It never changes what I earned, spent or reported.** It does not close anything at the bank.

## What the owner sees

Keep `/bank-accounts`, Add account, existing import controls and the current row layout. Make the account name a link to Transactions filtered to that account. Put occasional actions in one accessible `…` menu. Show a single **Show archived (n)** toggle only when needed. Archived rows carry an **Archived** label. If all accounts are archived, show them with Restore available rather than restarting onboarding.

| Owner's intent | Action | Result |
|---|---|---|
| “I mistyped the name.” | Rename | Change the label. Keep the same account, currency, type, institution and history. Warn before saving if name-based rules may behave differently. |
| “I don't use this anymore.” | Archive | Remove it from new entries, uploads and bank fetches. Offer Restore in the success message and on the archived row. |
| “I missed an old statement.” | Restore | Make it available for entry again. Existing period locks still apply. Nothing imports automatically. |
| “I created the wrong account.” | Delete account… | Check for dependencies, then confirm permanent removal only if safe. Available on active and archived rows. |

Archived rows offer **View transactions**, **Restore** and **Delete account…**. Keep bank-wide controls clearly labelled with the bank they affect. No account action forgets a browser, resets a saved export flow or affects a sibling account.

### One decision per dialog

- **Archive:** “Hide Checking from new entries and imports? Its transactions will still appear in reports.” **Cancel / Archive**.
- **Unused:** “Permanently delete Checking at Example Bank? This can't be undone.” **Cancel / Delete account**. Distinguish lookalike accounts with institution, type, currency and a short reference if needed.
- **In use:** “Checking is in 1 tax close and has 2 imports. Deleting it would break those records.” **Cancel / Archive instead**. Explain what archive does in the same dialog. For an already archived account, just offer **Done**.
- **Import in progress or awaiting review:** “Finish or discard the bank import first.” Link back to the existing import flow. Never discard work automatically.
- **Check failed or information changed:** Keep the account visible. Offer **Retry** or refresh the review. Never substitute archive for a failed delete.

Use the same confirmation component throughout. Cancel is the safe default. No typed account name, extra settings page or multi-step wizard.

## What the assistant can do

MCP keeps listing all owned accounts, including archived ones. For new entries, suggest only active accounts. For historical questions, include archived accounts and identify them by ID when names overlap. Archive is not evidence that a bank account closed or that a month had no activity.

Keep existing create and rename tools. Archive, restore and delete stay in Bank Accounts. If a saved target is archived or gone, explain the next step; never silently recreate it, switch accounts or retry a write against a matching name.

## Release acceptance

| ID | Demonstration |
|---|---|
| A1 | Create a mistaken account, cancel deletion, then confirm it. Only that account disappears. Deleting the last unused account leaves Add account available. |
| A2 | An account with no transactions but a saved report, import record or balance anchor cannot be deleted. The owner sees why, without seeing unrelated records. |
| A3 | Archive an account used last year. Its transactions, statements, tax review, exports and totals remain available, including when preparing last year's reports for the first time. Restore changes none of them. |
| A4 | An upload preview opened before archive cannot commit afterwards. Manual entry, bank fetch and assistant writes enforce the same rule. A pending bank capture must be resolved first. |
| A5 | Two accounts called “Checking” remain distinct in navigation and assistant totals. Renaming one never rewrites saved rules or past assignments. The owner can cancel after seeing the rule warning. |
| A6 | A second tab adds a dependency during delete confirmation. The owner sees a refreshed explanation; nothing linked is deleted or detached. A different owner cannot inspect or modify the account. |
| A7 | An MCP client using the existing list request still finds last year's archived account. It can retrieve that history but cannot post to a cached archived ID. After restore the same ID works again, subject to existing permissions and locks. |

## Where this stops

Deliver identity fixes and rename first, archive/restore next, then delete when the dependency checks pass. Each step works without the next. If deletion cannot be proven safe, ship archive alone rather than a destructive shortcut.

| Later need | Smallest useful next step, outside this release |
|---|---|
| Account visibility | Link to existing import batches and dated statement evidence. Never label a transaction sum as a bank balance. |
| Import integrity | Verify the destination and tie a capture to its committed batch before offering undo. Show coverage gaps separately from last import time. |
| Actual bank closure | Review eligible months in the tax-close flow. A closure date alone never proves zero activity or authorizes an attestation. |
| Duplicate accounts | Warn before creating a likely duplicate. Archiving does not correct double-counted imports. Require a separate reviewed design for merging. |

No new dashboard, connection model, balance store or speculative lifecycle states. Add search only if owners still struggle to locate accounts after archiving.
