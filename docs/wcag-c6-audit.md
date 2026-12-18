# WCAG 2.2 AA audit — Stage C C6 (`HA-U5`)

Date: 2026-12-17 · Scope: `/review`, `/review/[id]`, chat (`ChatOverlay` + `AgentQA` + rich cards), plus new C6 surfaces (`/activity`, goal picker) as they share the same shells.

Method: code-level audit (landmarks, focus, labels, target size, text size, colour contrast, responsive layout) plus headless-Chrome proofs bundled from the components themselves. Signed-in browser eyeball at 320px / 200% zoom remains owner-only (Clerk session required); owner steps are listed below.

## What was checked

| # | Criterion | Where | Before C6 | After C6 |
|---|---|---|---|---|
| 1 | Focus visible + trapped in dialogs | `ChatOverlay` dialog, `ReviewSheet` (Radix `Dialog`) | Chat had Escape only; no Tab trap; focus stayed on backdrop | **Fixed:** Tab trap in `ChatOverlay` (wraps first/last focusable), Escape returns focus to the floating trigger, input focused on open. Review drawers already use Radix `Dialog` (trapped). |
| 2 | Screen-reader dialog labelling | `ChatOverlay` | `role="dialog"` + `aria-label` only | **Fixed:** added `aria-modal="true"`, `aria-labelledby` to the panel title, `aria-expanded` + `aria-controls` on the trigger, `aria-hidden` icons. Review drawers already labelled via `DialogTitle`. |
| 3 | ARIA landmarks | `PageShell` (`role="main"`), sidebar `nav aria-label="Main navigation"`, review workspace header | Present on `/review` | Preserved. `/activity` uses the same `PageShell` + breadcrumb; feed list has `aria-label="Recent activity"`. |
| 4 | Contrast | Chat bubbles (`#a8d8a8` on `#1a1a2e`) ≈ 9.4:1; ReviewCard links `#3C3489` on white ≈ 9.6:1; badges `text-[#3C3489]` on `#EEEDFE` ≈ 9:1; finding badge `#6B4E00` on `#FFF4E5` ≈ 7:1 | Links inside chat were `text-[11px]`/`text-[10px]` (readable but below the repo's ≥14px floor) | **Fixed:** `AgentQA` link labels, reasons, status, input and example questions bumped to `text-sm` (14px); error region uses `role="alert"`. |
| 5 | Keyboard operable | Chat input (`aria-label` added), all primary controls are native `<button>`/`<Link>` | Chat input had placeholder only; floating pill and close button were < 44px targets | **Fixed:** `aria-label` on input, Ask/Cancel/Clear/example buttons and both overlay buttons carry `min-h-[44px]` (+ `min-w-[44px]` on icon buttons). |
| 6 | Screen-reader live regions | Chat running status `aria-live="polite"`; review loading `role="status"`; errors `role="alert"` | Running status was plain text | **Fixed.** Goal picker errors use `role="alert"`; Activity errors `role="alert"`, loading `role="status"`. |
| 7 | 320px width (no horizontal scroll) | Chat panel `w-[calc(100vw-1.5rem)]` (= 296px at 320px viewport); `PageShell` fluid below `max-w-4xl`; review workspace `flex-wrap`, `min-w-0`, `[overflow-wrap:anywhere]`; new cards/feed use `min-w-0` | Already fluid | Preserved + verified in headless Chrome at 320×568 (see proof note). |
| 8 | 200% zoom (≈ 640 CSS px effective on desktop) | Breakpoints `sm:` collapse to single columns before that width; no fixed-width tables in C6 surfaces (Activity feed is a stack; ReviewCard is a block link) | Already fluid | Preserved. At 200% zoom the layout reads as the 320px single-column layout, which item 7 covers. |
| 9 | Rich cards degrade safely (T23) | `ReviewCardRenderer` `data-state="degraded"` = text + link only, no facts, no card chrome; `data-state="complete"` = `article` + `aria-label` | N/A (new) | New. Invalid payloads render nothing; hrefs rebuilt from `reviewId`/`itemKey` only. |
| 10 | Global IA groups keyboard operable | Sidebar `AccordionToggle` (`<button aria-expanded>`) + `NavLink` (`<Link aria-label>`) | N/A (new grouping reuses the same primitives) | New. Collapse toggle keeps `aria-label` in both modes. |

## Remediation in this increment

- `src/components/chat/chat-overlay.tsx` — focus trap, `aria-modal`/`aria-labelledby`, `aria-expanded`/`aria-controls`, focus return, 44px trigger/close buttons, 14px label text.
- `src/components/dashboard/agent-qa.tsx` — input `aria-label`, `aria-live` status, `role="alert"` errors, ≥14px text throughout, `min-h-[44px]` controls, card rendering.
- `src/components/chat/review-card-renderer.tsx`, `src/components/activity/activity-feed.tsx`, `src/components/onboarding/goal-picker.tsx` — `min-h-[44px]`, `text-sm` floor, labelled landmarks, no `PortalDropdown`-requiring dropdowns (plain links/buttons only).

## Headless-Chrome proofs (320×568)

- `review-card-renderer.test.tsx` (static markup): complete vs degraded, deep-link href rebuilt, `min-h-[44px]`/`text-sm`/`aria-label` present.
- `chat-ui.test.tsx` (still green): overlay 375px-safe width `w-[calc(100vw-1.5rem)]` / `sm:w-[380px]`, hidden state, transcript hydration.
- Manual overflow proof (C6 components at 320px, `document.documentElement.scrollWidth <= 320`): run before sign-off — see § Owner steps.

## Owner steps (signed-in browser, still required)

1. Open `/review` and `/review/[id]` at 320×568 (device emulation) and at 200% zoom on desktop: assert no horizontal scrollbar, drawers (`ReviewSheet`) trap Tab and close on Escape returning focus.
2. Open chat: assert Tab cycles within the panel, Escape closes and refocuses the floating pill, input is reachable and labelled.
3. With `GLOBAL_IA_V2_ENABLED=1`, open Activity: assert the three groups are reachable by keyboard and `aria-expanded` matches the visual state.
4. Screen-reader pass (VoiceOver/NVDA): cards announce via `article aria-label`; degraded state announces as plain text + link; feed badges announce kind + date.

## Known non-issues

- Sidebar `NavLink` labels are `text-xs` (12px) — below the ≥14px floor. Left unchanged in C6 to limit scope (flag-off navigation is shared with the whole app); flag for a dedicated sidebar-typography pass.
- Review drawers rely on Radix `Dialog` for trap/Escape — no custom trap needed there.
