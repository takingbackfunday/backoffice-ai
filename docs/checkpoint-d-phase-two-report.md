# Checkpoint D — Direct bills & email-in: report

**Status:** Built tree-only 2026-12-09 (owner pulled Track D into container scope the same day, superseding the 2026-12-08 deferral). **Not deployed, no prod DDL.** `INBOUND_RECEIPTS_ENABLED` remains off/unset in prod; D1 rides the same obligations gate as `list_bills`. Schema step pending H2 confirmation; Resend receiving/MX + webhook secret are H1 owner setup before the flag can turn on.

## Delivered

- **D1 — Direct bills** (SDD §3.11):
  - Schema (tree only): `Bill.userId` (final required; prod multi-step nullable → backfill → required still pending at H2), `workOrderId` relaxed to nullable, `workspaceId` (`@map("projectId")`, required by the service when no work order), `BillSource` enum (`WORK_ORDER` default / `MANUAL` / `EMAIL`), indexes `[userId, status]`, `[workspaceId]`. `Workspace.bills` back-relation.
  - Ownership: `billOwnerWhere(userId)` = `{ userId, vendor: { userId }, OR: [direct+b-owned-workspace, via-owned-work-order] }` in `src/lib/mcp/obligations-data.ts`.
  - Service: `createDirectBill` / `updateDirectBill` / `deleteDirectBill` (owned vendor + project enforced, positive amounts, `source: MANUAL`).
  - Routes: `POST /api/bills`, `PATCH | DELETE /api/bills/[billId]` (`authedRoute`, zod v3 app side). Work-order bill creation stamps `userId`/`workspaceId`.
  - MCP: `create_direct_bill` (write, inside the existing `MCP_OBLIGATIONS_READS_ENABLED` block alongside `list_bills`); `list_bills` output gains `source` and nullable `workOrderId`/`projectId`. Output schemas, `docs/finance-mcp.md`, parity inventory updated.
  - UI: "+ Bill" per vendor row on `/vendors` → `DirectBillModal` (vendor fixed, project picker, amount/dates/notes) posting to `/api/bills`.
  - Accounting invariant unchanged: bills are evidence/payables only — never in P&L, tax close or cash flow.
- **D2 — Email-in** (SDD §3.12):
  - Schema (tree only, additive): `InboundReceiptAlias` (tokenHash lookup, sealed token under purpose `inbound-alias`, previous-token 14-day grace, enabled, lastUsedAt), `InboundEmail` (unique `providerEmailId` dedupe, `SenderTrust`, statuses, ignore reasons, counts), `Receipt.source` (`UPLOAD` default / `EMAIL` / `CAPTURE`), `Receipt.inboundEmailId`, `Receipt.originalFileKey` (private storage key; never a URL).
  - Pure routing (`src/lib/inbound-receipts/routing.ts`): token candidates (`received_for` → `to` → `cc`; local part case preserved — only the domain is lowercased), current/previous/grace matching, sender-trust classification, Resend payload normalization (subject truncated to 200), HTML→text sanitization.
  - Webhook `POST /api/webhooks/inbound-receipt`: Svix verification (missing/invalid → 401), metadata only, dedupe on `providerEmailId`, 50 emails/day/alias limit → `IGNORED`, then `enqueueJob('inbound-receipt', …)`. Unknown aliases acknowledged without recording. Flag off → 503.
  - Job (`processInboundEmail`, new `inbound-receipt` BackgroundJob type): fetches body/attachments fresh via the Resend receiving API (download URLs never persisted/logged), accepts ≤5 × ≤10 MB PDF/JPEG/PNG/WebP, stores originals privately (UploadThing key only), image vision / PDF file-parser / sanitized-body extraction, dedupe by `originalHash`, `Receipt(source: EMAIL, NEEDS_REVIEW)` rows. Invoice-shaped documents create draft `Bill(source: EMAIL)` **only** when the vendor already exists; payment instructions are never copied to bills. HIGH-confidence auto-link (amount ±0.01, date ±1d, mirroring `receipt-matching.ts`) only for `OWNER_VERIFIED` senders (verified Clerk addresses); unverified senders get suggestions only. Gmail forwarding confirmations are recorded and shown as `IGNORED` with reason, never auto-confirmed.
  - Alias/inbox APIs: `GET /api/receipts/inbound-alias`, attended `POST …/rotate`, `GET /api/receipts/inbound` (statuses + ignore reasons). All 404/`enabled:false` while the flag is off.
  - UI: email-in panel on `/receipts` (server-gated by the flag): forwarding address, rotate button, inbox table with trust/status/reason/counts.
  - MCP: `list_receipts` output gains `source`. Catalog unchanged while `INBOUND_RECEIPTS_ENABLED` is off (no new tools).

## Pinned semantics / deviations

- **Token case:** addresses are parsed preserving local-part case (domain lowercased only). Lowercasing the whole address corrupts base64url tokens — caught by the disposable suite during development and fixed in `parseAddress`.
- **Oversize/wrong-type attachments** are skipped; if none are usable, a receipt-shaped text/HTML body still produces a receipt, otherwise the email is `IGNORED` with a visible reason. Nothing is silently dropped.
- **Daily limit** is a rolling 24 h count of recorded emails per alias owner (≥50 → `IGNORED: daily-limit-exceeded`).
- **PDF extraction** reuses `openrouterPdfChat` with the receipt system prompt via new `extractReceiptDataFromPdf`; the shared transport's internal user prompt is statement-oriented, so receipt fidelity for scanned PDFs should be eyeballed at H5.
- **Original storage** follows the existing UploadThing service, storing only the file key for originals (12-month owner's private-mode preference from H1 still to confirm exact setup; thumbnails follow the existing receipt thumbnail path).
- **D1 has no dedicated flag** (PRD §5): `create_direct_bill` rides `MCP_OBLIGATIONS_READS_ENABLED` with `list_bills`, and the app routes are available to the signed-in owner in tree builds. Prod schema + deploy need their own H2/H4 approvals before any of this is live.

## Evidence (2026-12-09, local)

- Unit: routing suite 10 tests (token priority, grace/expiry, trust, payload normalization, address case, HTML strip); MCP finance suite updated (bill/receipt `source`, nullable bill fields, parity inventory with `create_direct_bill`) — full unit run 116 files / 1373 tests green; gate-3 inventory gains `lib/inbound-receipts/service.ts` (exempt: transaction-level matching).
- Disposable PG: new `test:inbound-postgres` suite 8 tests (routing + retry dedupe, rotation grace/expiry, 50/day limit, image → NEEDS_REVIEW receipt + EMAIL bill for existing vendor only, verified-only auto-link, Gmail confirmation ignored, oversize skip → body fallback, token-at-rest shape) with injected fetch/extract/storage deps — no network, no real TINs. Extended `test:obligations-postgres` (6 tests): direct bills list only through owned workspace+vendor, `createDirectBill` foreign-target refusals, update/delete ownership.
- Full sweep on the new schema: lint 0 errors, `tsc --noEmit` clean, splits 10 / tax1099 6 / debt-splits 8 / obligations 6 / inbound 8 / ledger 31 / property 17 / statements 16 green; allocation+phase-one 13/14 (sole failure is the pre-existing local PDF byte-equality artifact, identical at `06425ae`); `validate:sql` 23 queries OK; production build green; `build:capabilities --check` clean (no new pages).
- Not yet done: browser passes for the `/vendors` bill modal and `/receipts` email-in panel (need a deployed/preview build + signed-in session); CI has a new `inbound-postgres` step but has not run on this tree (unpushed).

## Remaining before reliance (exit criteria left)

- **H2:** prod DDL multi-step for `Bill` (add `userId` nullable → backfill from work orders → required; relax `workOrderId`; add `workspaceId`/`source` + indexes) and additive D2 tables/columns — per-step owner approval, Neon MCP prepare → rehearse → complete, guards reapplied, totals verified. Never `prisma db push` to prod.
- **H1 (D2 setup):** Resend receiving enabled on `inbound.backoffice.cv` + MX, `RESEND_INBOUND_WEBHOOK_SECRET` set, private-storage confirmation, owner sender addresses verified in Clerk.
- **H4:** deploy approval (push triggers CI + Deploy independently); enable `INBOUND_RECEIPTS_ENABLED=1` only after the above.
- **H5:** attended email-in safety review (bad signature → 401, retry dedupe, limits, trust labels, no auto-links for unverified senders, no public original URLs) with fixture mail before any real forwarding.
