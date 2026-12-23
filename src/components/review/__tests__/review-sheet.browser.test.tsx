import { build } from 'esbuild'
import { chromium, type Route } from 'playwright-core'
import { describe, expect, it } from 'vitest'

async function handleRoute(route: Route) {
  const path = new URL(route.request().url()).pathname
  if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
  return route.fulfill({ json: { data: null } })
}

async function buildSheet() {
  return build({
    write: false, bundle: true, jsx: 'automatic', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    stdin: {
      resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { ReviewSheet } from '@/components/review/review-sheet'
        const entries = Array.from({ length: 40 }, (_, i) => 'Entry ' + (i + 1))
        createRoot(document.getElementById('root')).render(
          <ReviewSheet title="Choose a category" onClose={() => {}}
            footer={<>
              <button type="button">Skip for now</button>
              <button type="button">Cancel</button>
              <button type="button">Apply to 40 entries</button>
            </>}>
            {entries.map(entry => <p key={entry}>{entry}</p>)}
          </ReviewSheet>
        )
      `,
    },
  })
}

describe('review sheet in Chrome', () => {
  it('keeps the footer pinned at 375px with no entries scrolling below it and no horizontal scroll', { timeout: 30_000 }, async () => {
    const js = await buildSheet()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', handleRoute)
      await page.goto('http://localhost/')
      // Stand in for the dialog positioning Tailwind provides in the real app;
      // the sheet's structural layout itself is inline-styled.
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;background:white}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })

      const apply = page.getByRole('button', { name: 'Apply to 40 entries' })
      await apply.waitFor()
      const dialogBox = await page.getByRole('dialog').boundingBox()
      const applyBox = await apply.boundingBox()
      expect(dialogBox).not.toBeNull()
      expect(applyBox).not.toBeNull()
      // Footer is reachable inside the sheet at 375px.
      expect(applyBox!.y + applyBox!.height).toBeLessThanOrEqual(812)
      expect(applyBox!.y + applyBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height)

      // Scroll the sheet body to the end: the footer must not move and no
      // entry may be rendered below it.
      await page.evaluate(() => {
        const scroller = [...document.querySelectorAll('div')]
          .find(el => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto')
        if (scroller) scroller.scrollTop = scroller.scrollHeight
      })
      const applyAfterScroll = await apply.boundingBox()
      expect(applyAfterScroll).not.toBeNull()
      expect(Math.abs(applyAfterScroll!.y - applyBox!.y)).toBeLessThanOrEqual(1)
      expect(applyAfterScroll!.y + applyAfterScroll!.height)
        .toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height)
      const lastEntryBox = await page.getByText('Entry 40').boundingBox()
      expect(lastEntryBox).not.toBeNull()
      expect(lastEntryBox!.y + lastEntryBox!.height)
        .toBeLessThanOrEqual(applyAfterScroll!.y + 1)

      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }))
      expect(widths.scroll).toBeLessThanOrEqual(widths.inner)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })

  it('keeps the footer reachable on a very short viewport (375x200) by scrolling the sheet itself', { timeout: 30_000 }, async () => {
    const js = await buildSheet()
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 200 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', handleRoute)
      await page.goto('http://localhost/')
      await page.addStyleTag({ content: '[role="dialog"]{position:fixed!important;z-index:40!important;inset:0;margin:auto;width:min(32rem,calc(100% - 2rem));max-height:90vh;background:white}' })
      await page.addScriptTag({ content: js.outputFiles[0].text })

      const apply = page.getByRole('button', { name: 'Apply to 40 entries' })
      await apply.waitFor()

      // Header + footer exceed 200px, so the sheet (not just its body) must
      // become the scroller, and the body must not collapse to nothing.
      const sheet = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]') as HTMLElement
        const entry = [...document.querySelectorAll('p')].find(el => el.textContent === 'Entry 1')
        return {
          overflowY: getComputedStyle(dialog).overflowY,
          scrollHeight: dialog.scrollHeight,
          clientHeight: dialog.clientHeight,
          bodyHeight: entry?.parentElement?.clientHeight ?? 0,
        }
      })
      expect(sheet.overflowY).toBe('auto')
      expect(sheet.scrollHeight).toBeGreaterThan(sheet.clientHeight)
      expect(sheet.bodyHeight).toBeGreaterThanOrEqual(64)

      // Scrolling the sheet to its end brings the footer's last row fully
      // into the viewport instead of leaving it clipped.
      await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]') as HTMLElement
        dialog.scrollTop = dialog.scrollHeight
      })
      const applyBox = await apply.boundingBox()
      const dialogBox = await page.getByRole('dialog').boundingBox()
      expect(applyBox).not.toBeNull()
      expect(dialogBox).not.toBeNull()
      expect(applyBox!.y + applyBox!.height).toBeLessThanOrEqual(200)
      expect(applyBox!.y + applyBox!.height)
        .toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height + 1)
      expect(await apply.isVisible()).toBe(true)

      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }))
      expect(widths.scroll).toBeLessThanOrEqual(widths.inner)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  })
})
