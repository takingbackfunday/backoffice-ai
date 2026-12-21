# Assignment experience — product decision, 2026-12-15

Companion to [PRD HA-I2, HA-I3, T31 and T32](./prd-mcp-first-hitl-assistant.md) and [Stage B SDD §§3.7, 4, 6 and 9](./sdd-mcp-first-hitl-assistant.md). These are target behaviours, not claims about production. All examples are illustrative.

## What users see

**Category** answers “What was it?” (Repairs). **Assignment** answers “What was it for?” (Oak Street). The bank account tells you where the money moved. A split replaces the parent for reporting; the parent remains the bank record.

```text
Transactions     All accounts v  All assignments v  Search...
Date    Description    Category       Assigned to            Amount
Dec 14  Hardware       Repairs        Oak Street             -245.00
Dec 13  Accounting     Software       Business overhead       -35.00
Dec 12  Grocer         Groceries      Personal                -45.00
Dec 11  Insurer        Insurance      Unassigned             -320.00
Dec 10  Supplies       Split (3)      Split (3)              -300.00
```

| Context | Standard destination | Creation | Empty state |
|---|---|---|---|
| Property | Property | Add property → New property | Unassigned |
| Freelance | Client | Add client → New client | Unassigned |
| Personal | Project | Add project → New project | No project (optional) |

Use **Assigned to** for mixed lists. Keep accessible names, column filters, rule previews, creation, pivot and explanatory text consistent. **Current:** Prisma/domain canonical is `Project` / `projectId`, with user-facing terms via `src/lib/terminology.ts` (`Client` / `Property` / `Project`). **Phase 4 additive compatibility:** REST/MCP dual-accept deprecated `workspaceId` aliases and reject conflicts; new inputs use `projectId`, and legacy mirrors are preserved where existing contracts require them (e.g. stored `RuleSuggestion.workspaceName`). `node scripts/check-project-naming.mjs` guards canonical naming (SDD 4.3); [the project canonicalization SDD](../specs/sdd-project-canonicalization.md) tracks the phases. Preserve legacy API aliases, URLs, saved pivot keys, workbook columns and MCP contracts.

## One picker

```text
+--------------------------------------+   +--------------------------+
| Search properties...                 |   | Search projects...       |
| PROPERTIES                           |   | PROJECTS                 |
|   Oak Street                         |   |   Home renovation        |
|   Pine Avenue                        |   |   Summer holiday         |
|   + Add property                     |   |   + Add project          |
| OTHER ASSIGNMENTS                    |   |   No project             |
|   Business overhead                  |   |   Split transaction      |
|     Shared across the business       |   +--------------------------+
|   Personal                           |
|     Exclude from business results    |   Freelance: substitute Clients
|   Unassigned — decide later          |   and Add client for Properties.
|   Split transaction                 |
+--------------------------------------+
```

- Share the choices across manual creation, inline edits, split lines, Rules, Upload and Review. Split is a contextual action on a whole row, never a project ID. A rule with no assignment action leaves the current assignment alone.
- For a custom dropdown use `PortalDropdown` in scroll containers, `useOutsideClick`, keyboard navigation, Escape and focus return. On narrow screens use a bottom sheet with the same choices. Target 44 px controls, 14 px or larger primary text and a 375×812 keyboard/mobile check.
- Personal purchases **and refunds** stay in bank history, cash movement and reconciliation. Exclude their lines from business measures and matching. Do not hide personal-account spending. Marking a line personal keeps its amount and category. For partial use, split or defer.
- Explain the consequence before confirmation. Honor locked dates, ownership, stale facts, linked rows and close impact. Give the owner a receipt and supported correction; AI proposals never commit on their own.

```text
Split -300.00           Category      Assigned to        Amount
                         Repairs       Oak Street        -150.00
                         Supplies      Pine Avenue       -100.00
                         Household     Personal           -50.00
Business portion 250.00     Personal 50.00      Remaining 0.00
                                           Cancel   Save split
```

## Hubs, setup and legacy accounts

```text
Properties / Client Hub                Settings > Business setup
Named activities only                  Type: Property
  Oak Street                           Business overhead    Rename
  Pine Avenue                          Personal             Rename
Business-wide                          Legacy assignments   Review
  Business overhead   View entries >
  Unassigned          Review >
```

- Provision **Business overhead** (`OTHER / SHARED_OVERHEAD`) and **Personal** (`OTHER / PERSONAL`) automatically at business setup or upgrade. No fake property, address, tenant, client or bank setup. Neither destination counts as an operating entity. A display-name edit preserves the ID and accounting role.
- Reuse active destinations by **role**, even when a legacy role sits on a property or client. With several eligible entries, show their names and roles and let the owner choose. Never auto-merge. Do not offer archived or incompatible choices for new assignments.
- An existing “Business” project with `UNATTRIBUTED` means undecided, even if the name sounds like overhead. Keep its transactions and rules intact. Offer owner review of specific rows with an option to defer. Do not convert an entire project based on its name or debit/credit totals.
- Show overhead separately in business reports; it is not automatically an operating expense or a property cost. Keep transfers, loan principal and deposits subject to existing accounting treatment. Preserve the existing optional proration policy; allocating for a report must not rewrite source rows. Flag unresolved coverage instead of presenting it as final.

## Upload and Review

```text
Upload > Map & import                         Review > December
Account: Checking                             Selected accounts: 1
File default (optional): None                 1. Check assignments
Row 1: Oak Street (rule)   [Change]            2. Confirm one category group
Row 2: Personal (owner)    [Change]            3. Resolve rent vs deposit
Row 3: Possible repeat     [ ] Include         4. Save / resume / finish
Import > Review imported transactions          Receipt > Correct if eligible
```

An explicit row choice, including **Unassigned**, wins over a rule. An optional file default fills only rows without a choice or rule. For example, with Oak Street as the file default, a Pine Avenue rule still selects Pine Avenue and an explicit clear stays unassigned. Show the source of each choice before import. Skipped duplicates retain their existing assignment.

Personal is distinct from unresolved. Review scope never expands automatically. Stage B supports individual assignment decisions and single-category batches with exclusions. Bulk assignment cards, guided whole-history cleanup and new overhead analytics are follow-ons.

## Acceptance examples

1. A landlord has two properties plus a legacy property named “Business” with `UNATTRIBUTED`, a `PERSONAL` property and a renamed `SHARED_OVERHEAD` project. Count two properties. Show both built-ins exactly once, preserve all historical IDs and do not infer a role from the names.
2. A freelance owner has a client named “Personal”. Keep that standard client, provision a distinct personal destination, and distinguish them in the picker. Two concurrent setup requests leave exactly one new entry per missing role.
3. Explicitly clear a rule suggestion on a CSV, Excel, PDF or attended statement. Reload; the row remains unassigned. Re-import an overlapping file and verify counts, genuine repeats and unchanged historical assignments.
4. Mark a purchase and its refund personal. Bank totals are identical, business results and matching exclude both. On a mixed split count only eligible lines exactly once. Confirm and correct a valid assignment, then check stale, locked and linked refusals.
5. In Personal, verify that leaving the project empty causes no “needs assignment” prompt. In business accounts, check a renamed overhead destination in filters, preview, report and receipt without changing its accounting treatment.
