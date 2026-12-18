# SDD: Stage D — Owner-Approved Dispatch, Digests, Voice Input & Delegated Preparation

> **Status update (2026-12-17): SCRAPPED.** Stage D will not be built (see `docs/stage-c.md`); this document is retained for traceability only. Its dispatch/voice proposals are not part of the product roadmap.

**Product:** Backoffice · **Status:** Proposed (implementation-ready for Stage D; requires separate product approval after Stage C) · **Date:** 2026-12-14

**Companion PRD:** [PRD: Human-in-the-Loop Financial Review & Shared-Foundation Assistant](./prd-mcp-first-hitl-assistant.md) (Rev 5)
**Prerequisites:** [Stage A SDD](../archive/sdd-stage-a-hardening.md), [Stage B SDD](./sdd-mcp-first-hitl-assistant.md), and [Stage C SDD](./sdd-stage-c-extensions.md) must be shipped and verified.

> **Hard Delegation Ceiling (`HA-H8`):** Stage D **never** grants Level 5 autonomy. There is **no standing authority** to send emails, settle invoices, post categories, decide tax treatment, or move money. Every outbound message requires an attended, per-message owner approval after live balance revalidation.

---

## 0. Agent Execution Guardrails (Read Before Coding)

1. **Prisma v7 import:** Always `import { PrismaClient } from '@/generated/prisma/client'` (never `@/generated/prisma`).
2. **Adapter:** `PrismaNeon` (WebSocket) only. Never `PrismaNeonHttp`.
3. **Money:** Use `src/lib/money.ts` (`decimal.js`) for all amounts; never raw `Number()` arithmetic.
4. **Business type and assignment:** Scope by `userId` and recheck the selected accounts and saved `UserPreference.businessType` before preparing a review or digest. Client reminders require Freelance. Apply Stage B's per-line `projectId` rules: personal entries stay in bank history and out of business matching. Check per-field Prisma mappings; run `pnpm validate:sql` after any raw SQL change.
5. **Auth wrappers:**
   - Standard owner routes: `authedRoute` (`src/lib/api-handler.ts`, rejects `role === 'tenant'`).
   - Outbound dispatch routes: **attended browser session only** (`attendedRoute` — cookie session, no `Authorization` header, exact same origin). Never allow MCP, Omni, or cron to invoke outbound dispatch. **Reuse the existing `src/lib/attended-request.ts` helpers** (`isBrowserSessionRequest`, `checkAttendedRequest`) already used by `taxCloseRoute({ attended: true })`; either wrap them in a small `attendedRoute` in `src/lib/api-handler.ts` or apply them per route — do not write a new attendance check.
6. **UI rules:** Target `≤ 400` lines per component; use `PageShell` (`contentWidth="lg"`), `PortalDropdown`, `min-h-[44px]` primary buttons, and `≥ 14px` body text. Every new `page.tsx` must ship a `page.capabilities.ts` sidecar (`pnpm run build:capabilities --check`).
7. **Feature gate:** Gate all Stage D capabilities behind `STAGE_D_ENABLED=1` (default off). Return `404` from Stage D API routes when disabled.

---

## 1. Scope & Requirement Traceability

| PRD ID | Capability | Key Invariant |
|---|---|---|
| **HA-C1 (D)** | Owner-approved reminder dispatch from a dedicated review | Preview final recipient, amount, subject, body, and attachments; revalidate live unpaid balance on commit; distinguish `not_configured` / `not_sent` / `unknown` / `accepted` / `failed`; never auto-send. |
| **Stage D** | Configurable read-only digests | Opt-in schedule (`WEEKLY` / `MONTHLY`); summarizes observed coverage and open `/review` items via Resend; zero write authority; one-click pause/disable. |
| **Stage D** | Voice input for Omni Q&A | Populates the chat input box only; never auto-submits a write or acts as an approval gesture. |
| **HA-C6** | Opt-in delegated preparation | Scheduled `BackgroundJob` creates a **draft** `FinancialReview` + deterministic queue with explicit preference attribution and one-click revocation. Never posts, categorizes, matches, or sends. |

---

## 2. Data Model & Tracked Migration

Add to `prisma/schema.prisma` via a tracked Prisma migration (`pnpm prisma migrate dev --name stage_d_dispatch_and_prep`).

**Also required in this migration (referenced below but missing from Stage B's schema):**
- Add `REMINDER_DISPATCH` to the `ReviewReceipt.actionType` enum (`ALTER TYPE ... ADD VALUE` or Prisma enum migration) used by §3.1.
- Add delegated-prep attribution fields to `FinancialReview` — `preparedBy String?` and `scheduleId String?` — since Stage B's model has no `metadata` column. Do not introduce an untyped JSON blob for this.

```prisma
enum OutboundDeliveryStatus {
  NOT_CONFIGURED
  NOT_SENT
  UNKNOWN
  ACCEPTED
  FAILED
}

model OutboundDispatchLog {
  id                  String                 @id @default(cuid())
  userId              String
  reviewId            String?
  invoiceId           String
  recipientEmail      String
  subject             String
  bodyPreview         String                 // sanitized plain-text snapshot (max 2000 chars)
  attachmentNames     String[]               @default([])
  revalidatedDueCents Int
  currency            String
  status              OutboundDeliveryStatus
  providerMessageId   String?
  errorMessage        String?
  idempotencyKey      String                 @unique
  receiptId           String?
  createdAt           DateTime               @default(now())
  updatedAt           DateTime               @updatedAt

  @@index([userId, createdAt])
  @@index([invoiceId])
}

model DelegatedPrepSchedule {
  id                  String    @id @default(cuid())
  userId              String    @unique
  enabled             Boolean   @default(false)
  cadence             String    // 'MONTHLY' | 'QUARTERLY'
  dayOfMonth          Int       @default(1) // 1..28
  accountIds          String[]
  lastPreparedAt      DateTime?
  lastReviewId        String?
  revokedAt           DateTime?
  createdAt           DateTime  @default(now())
  updatedAt           DateTime  @updatedAt
}

model DigestSchedule {
  id                  String    @id @default(cuid())
  userId              String    @unique
  enabled             Boolean   @default(false)
  cadence             String    // 'WEEKLY' | 'MONTHLY'
  dayOfWeekOrMonth    Int       @default(1)
  lastSentAt          DateTime?
  createdAt           DateTime  @default(now())
  updatedAt           DateTime  @updatedAt
}
```

---

## 3. Shared Domain Services (`src/lib/domain/`)

### 3.1 Reminder Dispatch (`src/lib/domain/reminder-dispatch.ts`) — `HA-C1 (D)`

1. **`previewReminderDispatch(userId, input)`**
   - Loads `Invoice` (scoped by `userId`), computes live totals via `computeInvoiceTotals` and status via `deriveInvoiceStatus`.
   - Rejects (`409`) if status is `DRAFT`, `PAID`, `VOID`, or `remainingCents <= 0`.
   - **Derive the recipient server-side:** resolve `recipientEmail` from the invoice’s owned client/tenant record (client profile email for freelance invoices, lease tenant email for rent invoices). Never accept `recipientEmail` or an arbitrary file path from the request body. Attachments are limited to the server-generated invoice PDF (allowlist `'invoice_pdf'` → generated server-side, max 1); never accept client-supplied URLs or names.
   - Checks candidate unlinked bank credits via Stage C's `getInvoiceCandidateCredits(userId, invoiceId, scope)` using the owned review's accounts and dates. Show possible payments as a warning.
   - Returns `{ invoiceId, recipientEmail, subject, body, attachmentNames, remainingCents, currency, candidateCredits, resendConfigured: Boolean(process.env.RESEND_API_KEY) }`. The preview response’s `recipientEmail` is shown read-only in the UI.
2. **`commitReminderDispatch(userId, input)`**
   - **Idempotency first:** Check `OutboundDispatchLog` by `idempotencyKey`. If found for `userId`, return existing record without re-sending.
   - **Live revalidation:** Re-fetch `Invoice` inside a `Serializable` transaction; verify `userId`, `status` is still unpaid (`ISSUED`/`OVERDUE`/`PARTIAL`), and `remainingCents === input.expectedRemainingCents`. If changed, throw `DomainError('Invoice balance changed since preview', 409, 'STALE_BALANCE')`. **Re-derive `recipientEmail` and regenerate any attachment server-side from the current invoice** before logging/sending; never trust a recipient, email body target, or attachment path from the request. Store the derived recipient in `OutboundDispatchLog`.
   - **No Resend key:** If `!process.env.RESEND_API_KEY`, insert `OutboundDispatchLog` with `status: 'NOT_CONFIGURED'` and return it (do **not** fake success).
   - **Send via Resend:** Insert `OutboundDispatchLog` with `status: 'NOT_SENT'` first, then call Resend outside the DB transaction:
     - On HTTP 2xx with `id`: update `status: 'ACCEPTED'`, `providerMessageId`.
     - On network timeout / ambiguous 5xx: update `status: 'UNKNOWN'`, `errorMessage`.
     - On explicit 4xx rejection: update `status: 'FAILED'`, `errorMessage`.
   - Create a `ReviewReceipt` (`actionType: 'REMINDER_DISPATCH'`) linked to `OutboundDispatchLog.receiptId` showing exact delivery status.

### 3.2 Delegated Preparation (`src/lib/domain/delegated-prep.ts`) — `HA-C6`

- **`runDelegatedPrepForUser(userId, nowUtc)`**
  - Loads `DelegatedPrepSchedule` (`enabled: true`, `revokedAt: null`).
  - Computes target period (previous completed month or quarter in UTC).
  - If a `FinancialReview` already exists for `(userId, periodStart, periodEnd)`, exits as no-op.
  - Creates a `FinancialReview` with `userId`, the schedule's validated `accountIds`, `status: 'IN_PROGRESS'`, `preparedBy: 'DELEGATED_PREP'`, and `scheduleId: schedule.id` (typed columns added in §2).
  - Runs **read-only** `getObservedCoverage()` and `buildReviewQueue()` — **zero** financial writes, **zero** category updates, **zero** emails.
- **`revokeDelegatedPrep(userId)`**
  - Sets `enabled: false`, `revokedAt: new Date()`. Takes effect immediately before any next job run.

### 3.3 Configurable Digests (`src/lib/domain/digest-service.ts`)

- **`runDigestForUser(userId, nowUtc)`**
  - Loads `DigestSchedule` (`enabled: true`).
  - Gathers open `FinancialReview` count, latest observed transaction dates per account, and unread Stage C monitor alerts (read-only).
  - Sends one summary email via Resend with deep links to `/review` (never includes raw credentials or full bank memos). Skips gracefully if `RESEND_API_KEY` is absent.

---

## 4. API Surface & Exact Zod Schemas (`src/lib/domain/stage-d-schemas.ts`)

```ts
import { z } from 'zod'

// Input schema: recipientEmail is NOT an input. The preview/commit response includes
// recipientEmail, derived server-side from the invoice's owned client/tenant record.
export const ReminderDispatchPreviewSchema = z.object({
  invoiceId: z.string().min(1),
  reviewId: z.string().min(1),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(2000),
  attachmentNames: z.array(z.literal('invoice_pdf')).max(1).default([]),
})

export const ReminderDispatchCommitSchema = ReminderDispatchPreviewSchema.extend({
  expectedRemainingCents: z.number().int().positive(),
  confirmedSend: z.literal(true),
  idempotencyKey: z.string().uuid(),
})

export const DelegatedPrepScheduleSchema = z.object({
  enabled: z.boolean(),
  cadence: z.enum(['MONTHLY', 'QUARTERLY']),
  dayOfMonth: z.number().int().min(1).max(28),
  accountIds: z.array(z.string().min(1)).min(1),
})

export const DigestScheduleSchema = z.object({
  enabled: z.boolean(),
  cadence: z.enum(['WEEKLY', 'MONTHLY']),
  dayOfWeekOrMonth: z.number().int().min(1).max(28),
})
```

| Method | Route | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/reviews/reminders/preview` | `authedRoute` | Revalidate invoice & return preview + candidate credit warnings |
| `POST` | `/api/reviews/reminders/send` | `attendedRoute` | Attended-only dispatch; returns exact `OutboundDeliveryStatus` |
| `GET` / `PUT` | `/api/settings/delegated-prep` | `authedRoute` | Read or update `DelegatedPrepSchedule` |
| `POST` | `/api/settings/delegated-prep/revoke` | `authedRoute` | Immediate one-click revocation (`HA-C6`) |
| `GET` / `PUT` | `/api/settings/digest` | `authedRoute` | Read or update `DigestSchedule` |

Add `BackgroundJob` types `'delegated-prep'` and `'digest-email'` to `src/lib/background-jobs.ts`, triggered by the existing internal cron sweep (`INTERNAL_CRON_SECRET`).

---

## 5. UI Components (each ≤ 400 lines)

1. **`src/components/review/reminder-dispatch-drawer.tsx`**
   - Renders recipient (server-derived, read-only — not an editable field), amount due, currency, subject, body, attachments, and any unlinked candidate credits.
   - Primary button: **Send reminder to {recipientEmail}** (`min-h-[44px]`), disabled if `resendConfigured === false` (shows clear *"Email delivery not configured — copy draft instead"*).
   - Displays exact delivery state badge (`Accepted`, `Failed`, `Unknown — check before retrying`, `Not configured`).
2. **`src/components/settings/delegated-prep-panel.tsx`**
   - Lives in Settings → **AI & Automation** (`HA-D4`).
   - Explains clearly: *"Creates a draft review on your schedule. Never categorizes, posts payments, or sends messages."*
   - Includes **Revoke scheduled preparation** button.
3. **`src/components/settings/digest-panel.tsx`**
   - Toggle + cadence selector (`Weekly` / `Monthly`) in Settings → **AI & Automation**.
4. **`src/components/chat/voice-input-button.tsx`**
   - Uses browser `SpeechRecognition` / `webkitSpeechRecognition` when supported (hidden gracefully if unsupported).
   - Appends transcript text into the Omni input box **only** — user must still press Send, and Omni remains read-only.

---

## 6. Test Matrix & Sequential Build Checklist

| Scenario | Layer | File | Key Assertions |
|---|---|---|---|
| **T19-D** (Reminder dispatch + stale balance + Resend states) | Postgres integration | `src/lib/domain/__tests__/reminder-dispatch.postgres.test.ts` | Paid/draft/stale-balance rejected (409); idempotency key prevents double send; `NOT_CONFIGURED`, `ACCEPTED`, `UNKNOWN`, `FAILED` all persisted accurately; non-attended request rejected (403); client-supplied recipient/attachment fields are ignored and recipient is always re-derived from the owned invoice (tamper case yields the stored client/tenant email, not the injected address). |
| **T26** (Delegated prep + revocation) | Postgres integration | `src/lib/domain/__tests__/delegated-prep.postgres.test.ts` | Scheduled run creates draft `FinancialReview` with attribution and zero financial writes; after revoke, next run is a no-op. |

### Sequential Milestones

1. **Milestone D1 — Schema & Domain Services**
   - Add `OutboundDispatchLog`, `DelegatedPrepSchedule`, `DigestSchedule` to `prisma/schema.prisma`; run tracked migration + `pnpm prisma generate`.
   - Implement `stage-d-schemas.ts`, `reminder-dispatch.ts`, `delegated-prep.ts`, `digest-service.ts`.
   - **Verify:** `pnpm test src/lib/domain && pnpm validate:sql`
2. **Milestone D2 — API Routes & Background Jobs**
   - Implement the 5 routes gated by `STAGE_D_ENABLED === '1'` (`attendedRoute` on `/api/reviews/reminders/send`).
   - Wire `'delegated-prep'` and `'digest-email'` into `src/lib/background-jobs.ts`.
   - **Verify:** `pnpm lint && pnpm test && pnpm build`
3. **Milestone D3 — UI & Verification**
   - Build `reminder-dispatch-drawer.tsx`, `delegated-prep-panel.tsx`, `digest-panel.tsx`, and `voice-input-button.tsx`.
   - Run `T19-D` and `T26` Postgres integration tests.
   - **Verify:** `pnpm run build:capabilities --check && pnpm lint && pnpm test && pnpm validate:sql && pnpm build`
