# Stage B0 — One financial identity, many properties or clients

**Backoffice · Proposed · 2026-12-14** · Companion to the [periodic review PRD](./prd-mcp-first-hitl-assistant.md). Establish the identity and assignment rules after Stage A's migration baseline, before building the review queue. The review UI and receipts ship in Stage B.

## 1. The decision

One login manages **one set of finances**: Personal, Property or Freelance. A bank account belongs to that set once. It can serve many properties or many clients. Its statement can contain personal purchases or refunds. We import the whole statement and let the owner say what each entry was for.

| Question | Stored as | Owner sees |
|---|---|---|
| What am I managing? | `FinancialIdentity.kind` | Personal finances / Rental properties / Freelance work |
| Where did the money move? | `Account` | Rental checking |
| What was it? | `Category` | Repairs |
| Which activity was it for? | One assignment per ledger line | Oak Street, Pine Street, Business overhead, Personal or Unassigned |

`Workspace` and `Project` currently identify **the same record** (`prisma/schema.prisma`, `Workspace @@map("Project")`). Neither represents the owner's books. Keep `Project` / `projectId` as the technical name for that existing record in new domain contracts and storage. `financialIdentityId` is a different key. A job remains work for a client; a unit remains part of a property.

## 2. What the owner does

Ask **“What do you want to manage in Backoffice?”** once. Show three choices and accept one, with no switcher or “Both” option. The selected identity determines the available activities, not the owner's permissions.

| Choice | Create / browse | Transaction, rule, filter and report wording |
|---|---|---|
| Personal | Optional personal projects (`OTHER`) | **Project** when used; no landlord or client setup, no “Mark as personal” prompt |
| Property | **Add property** → **New property** → units and leases | **Property**; list properties, plus Business overhead, Personal and Unassigned |
| Freelance | **Add client** → **New client** → jobs and invoices | **Client**; list clients, plus Business overhead, Personal and Unassigned |

Use one label resolver and assignment picker across creation, Transactions (including accessible names and split lines), Rules, Upload, Review, Pivot and in-app explanations. Use **Assigned to** where the control spans kinds of destination. Never ask an owner to choose a “Workspace” for a bank row. Keep existing URLs, saved pivot keys, workbook contracts and MCP field names compatible.

For business accounts, the optional account question is **“Which properties use this account?”** or **“Which clients use this account?”** with multi-select and **Skip**. Explain: “This helps us find possible matches. It won’t assign every transaction.” Editing that list changes future suggestions only. On import, say **“Personal purchases on this statement? Import everything and mark those entries as personal during review.”**

### Example: one statement, four different decisions

| Rental checking | Owner's choice | Consequence |
|---|---|---|
| +$1,200 credit | Oak Street | Compare with Oak Street charges; still requires a separate rent or deposit decision |
| −$180 plumber | Pine Street | Repairs for Pine Street |
| −$30 bookkeeping subscription | Business overhead | Cost shared across the rental business |
| −$45 groceries | **Mark as personal** | Still in checking; excluded from business income and expenses |

Bank movement is **+$945**. All four entries count toward observed coverage. No rent has been recorded just by assigning the credit. **Unassigned** means “I haven't decided”; it never means personal or overhead.

## 3. Database and compatibility contract

Target constraints after backfill (all schema changes via tracked migrations):

| Record | Keys and constraints |
|---|---|
| `FinancialIdentity` | Stable `id` PK, `userId` unique, `kind` enum `PERSONAL / PROPERTY / FREELANCE`, timestamps. Also unique `(userId, id)` for owner-bound references. No default kind. |
| `Account`, existing `"Project"` | Retain `userId` and IDs. Add `financialIdentityId`; composite FK `(userId, financialIdentityId)` → `FinancialIdentity(userId, id)`. Unique `(financialIdentityId, id)` on each. |
| `AccountProject` | Optional many-to-many hints. PK `(accountId, projectId)`, plus `financialIdentityId`. Composite FKs `(financialIdentityId, accountId)` and `(financialIdentityId, projectId)` to the respective roots. Index reverse lookup by identity and project. Only active, standard properties or clients of the matching kind are eligible. |
| `FinancialReview`, `ReviewReceipt` (Stage B) | Store the same owner-bound identity FK. Resolve the review's explicit account IDs and import links within it. No caller-supplied identity selector. |
| `Transaction`, `TransactionSplit` | Inherit identity through the account. Use the existing nullable `projectId` on the **line**. A split parent carries no assignment. No duplicate identity, personal flag or account-wide assignment column. |

- In Prisma adapters translate `workspaceId` ↔ `projectId` once. Respect field-specific mappings: e.g. `"Transaction"."projectId"`, `"LedgerLine"."workspaceId"` and `"TimeEntry"."workspaceId"`. Normalize the transaction GET filters and PATCH body at the route boundary. Accept existing spellings plus canonical `projectId`; reject conflicting values instead of silently ignoring an edit. Test omitted (no change) versus explicit `null` (clear). Do not create a second copy of the projects table or rename IDs in saved proposals.
- `requireFinancialIdentity(userId)` loads the one confirmed identity server-side. Check owner, identity, kind, active status and role for targets on creation, assignment, rules, imports, splits and matching. Share this policy across web routes, Omni, MCP and jobs. Personal permits ordinary `OTHER` projects, Property permits `PROPERTY`, Freelance permits `CLIENT`. Business identities also support the accounting destinations below. Hiding a navigation item is insufficient.
- Reuse `WorkspaceAccountingRole` and `src/lib/workspaces/accounting-role.ts`. Expose active `OTHER / PERSONAL` and `OTHER / SHARED_OVERHEAD` destinations by **role**, never by name. Reuse an unambiguous existing destination; provision missing ones once at business setup. If several qualify, ask the owner which to use for future entries. Preserve all prior assignments. `UNATTRIBUTED` and `null` both need a decision. A Personal **identity** is distinct from a `PERSONAL` **line treatment** in business books.

## 4. Assignment, matching and reporting

1. **Import all eligible rows once.** Apply normal deduplication and locks. Use the owner's explicit row choice (including clear) first, then a validated active rule. Otherwise leave unassigned. Show rule results in preview. An invalid target requires correction, never a fallback assignment. Account links, having just one property, payee similarity and matching amounts cannot authorize assignment.
2. **Find evidence without guessing.** Restrict searches to in-scope accounts and dates. An explicit standard assignment controls which property/client can use that row, regardless of account hints. For unassigned rows, links can suggest candidates; show competing destinations together on one item. Require a separate assignment before recording rent/deposit. A changed assignment invalidates the preview. Personal and overhead lines never become rent, deposit or client-payment candidates.
3. **Mark as personal** is a single-row assignment in Property or Freelance. Show “Keep $45 in Rental checking and exclude it from business expenses.” On confirmation update only that line's project reference, never change the role of the original project. Keep the amount, category, bank record and review history. Offer correction with the prior destination. A refund works the same way. No inferred personal decision from merchant text.
4. **Protect existing decisions.** Reuse the eligibility and close-impact checks in `src/lib/finance/property-changes/` plus deposit, split, scope and lock checks. Revalidate inside the write transaction. Route linked or locked rows to their existing correction flow. For a partly personal purchase use the existing split editor when available; otherwise defer. Never change the entire parent or silently rewrite an allocation, payment or issued statement.
5. **Show both views accurately.** Account cash movement, raw exports, statement reconciliation and coverage include personal entries exactly once. Business income, expenses, property/client results and business tax candidates exclude personal lines even if a category suggests otherwise. Preserve transfer/card settlement handling. Use `src/lib/ledger/ledger-lines.ts` and the existing owner-equity treatment in `financial-statements/classify.ts`. Flag conflicting saved `personalWorkspaceIds` or tax allocations for review before relying on affected drafts. Personal-mode spending remains ordinary personal activity.

## 5. Rollout and future identities

1. **Expand and verify.** Rehearse on an isolated database branch with the direct migration connection. Add nullable identity FKs first. Compare owner-by-owner counts, per-currency ledger sums, splits, links and historical report snapshots before and after. Keep legacy reads during transition.
2. **Set up once.** Make `/api/setup/business-type` idempotent and transactional, including seeding. A retry of the same kind returns the same identity; a conflicting choice cannot replace it. Derive the legacy `businessType` preference from the confirmed identity. Generic preference updates and browser storage cannot change it.
3. **Existing owners.** Present the saved choice for confirmation. Missing, `both` or incompatible histories require an explicit resolution; never guess from labels or silently convert, merge, delete or hide records. Keep historical access and hold incompatible owners out of the pilot until resolved. A personal transaction in business books is **not** an incompatible identity. Backfill compatible roots atomically and idempotently; validate FKs and tighten nullability only after every affected owner is resolved.
4. **Future, not in this release.** Before allowing a second identity, scope remaining owner-only data (categories, rules, reports, locks, settings, exports and grants) and every read/write to a selected identity, test isolation, then relax the unique-user constraint. No sharing accounts or copying ledger entries between identities.

**Release checks:** `T30` setup, mode enforcement and legacy migration; `T31` many properties/clients per account and correct match scope; `T32` personal charge/refund, mixed split, business vs bank totals and correction. Exercise server paths as well as visible labels. Stage B's review receipts and revalidation complete these checks.
