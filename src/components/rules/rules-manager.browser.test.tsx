import { build, type Plugin } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const T1 = '2026-12-18T10:00:00.000Z'
const T2 = '2026-12-18T11:00:00.000Z'
const T4 = '2026-12-18T13:00:00.000Z'
const T5 = '2026-12-18T14:00:00.000Z'

function ruleFixture(value: string, updatedAt: string, isActive = true) {
  return {
    id: 'rule-1',
    name: `${value} → Software`,
    priority: 50,
    categoryName: 'Software',
    categoryId: 'cat-1',
    categoryRef: { id: 'cat-1', name: 'Software', group: { id: 'g1', name: 'Expenses' } },
    payeeId: null,
    payee: null,
    // Dual assignment shape: canonical projectId/project beside legacy mirrors.
    projectId: null,
    project: null,
    workspaceId: null,
    workspace: null,
    setNotes: null,
    conditions: { all: [{ field: 'description', operator: 'contains', value }] },
    isActive,
    updatedAt,
  }
}

const v1 = ruleFixture('ACME', T1)
const v2 = ruleFixture('ACME HOSTING', T2)
const saved = ruleFixture('ACME FINAL', T4)
const toggled = ruleFixture('ACME FINAL', T5, false)
const categoryGroups = [{ id: 'g1', name: 'Expenses', categories: [{ id: 'cat-1', name: 'Software' }] }]

// RulesManager uses next/navigation + next/link; stub both for the browser bundle.
const stubNext: Plugin = {
  name: 'stub-next',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^next\/(navigation|link)$/ }, (args) => ({ path: args.path, namespace: 'stub-next' }))
    buildApi.onLoad({ filter: /.*/, namespace: 'stub-next' }, (args) => ({
      contents: args.path === 'next/navigation'
        ? `export const useSearchParams = () => new URLSearchParams('')`
        : `import React from 'react'\nexport default function Link(props) { const href = typeof props.href === 'string' ? props.href : '#'; const { href: _ignored, ...rest } = props; return <a href={href} {...rest}>{props.children}</a> }`,
      loader: 'jsx',
      resolveDir: process.cwd(),
    }))
  },
}

describe('rules manager stale-edit protection in Chrome', () => {
  it('refreshes on focus, preserves open edits, reloads the latest version, sends a canonical projectId save, then CAS revisions for toggle/delete', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      plugins: [stubNext],
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { RulesManager } from '@/components/rules/rules-manager'
        createRoot(document.getElementById('root')).render(
          <RulesManager
            initialRules={${JSON.stringify([v1])}}
            initialProjects={[]}
            initialPayees={[]}
            initialAccounts={[]}
            initialCategoryGroups={${JSON.stringify(categoryGroups)}}
            aiSuggestionsEnabled={false}
            aiNudgeDismissed={true}
          />
        )
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      const patches: Array<Record<string, unknown>> = []
      const deletes: string[] = []
      let serverRule = v2
      let rulesGets = 0
      await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        const path = url.pathname
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (path === '/api/rules/preview') return route.fulfill({ json: { data: [], meta: { matchCount: 0 } } })
        if (path === '/api/rules' && request.method() === 'GET') {
          rulesGets += 1
          return route.fulfill({ json: { data: [serverRule] } })
        }
        if (path === '/api/rules/rule-1' && request.method() === 'PATCH') {
          const body = request.postDataJSON() as Record<string, unknown>
          patches.push(body)
          // Editor saves carry conditions; toggles only carry isActive.
          return route.fulfill({ json: { data: 'conditions' in body ? saved : toggled } })
        }
        if (path === '/api/rules/rule-1' && request.method() === 'DELETE') {
          deletes.push(request.url())
          return route.fulfill({ json: { data: { deleted: true } } })
        }
        if (path === '/api/rules/apply') return route.fulfill({ json: { data: { updated: 0, total: 0 } } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js.outputFiles?.[0]?.text ?? '' })

      // Open the editor and make a local edit.
      await page.getByRole('button', { name: 'Edit rule' }).waitFor()
      await page.getByRole('button', { name: 'Edit rule' }).click()
      const conditionInput = page.getByLabel('Condition value')
      await conditionInput.waitFor()
      expect(await conditionInput.inputValue()).toBe('ACME')
      await conditionInput.fill('ACME EDITED')

      // The rule changes elsewhere (server now at v2); returning focus refreshes
      // the list, warns in the editor, and preserves the open edits.
      serverRule = v2
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.getByTestId('rule-stale-warning').waitFor()
      expect(await conditionInput.inputValue()).toBe('ACME EDITED')
      expect(rulesGets).toBeGreaterThanOrEqual(1)

      // Reload latest discards the preserved edits and adopts v2.
      await page.getByRole('button', { name: 'Reload latest version' }).click()
      await page.waitForFunction(
        (expected) => {
          const el = document.querySelector('input[aria-label="Condition value"]') as HTMLInputElement | null
          return !!el && el.value === expected
        },
        'ACME HOSTING',
      )
      expect(await page.getByTestId('rule-stale-warning').count()).toBe(0)

      // Saving from the reloaded editor submits the canonical projectId
      // (never the legacy workspaceId) with the reloaded revision (T2), and
      // adopts the server-returned rule (new revision T4).
      await conditionInput.fill('ACME FINAL')
      await page.getByRole('button', { name: 'Update & apply' }).click()
      await page.getByRole('button', { name: 'Apply to existing transactions', exact: true }).click()
      await page.getByRole('button', { name: 'Edit rule' }).waitFor()
      expect(patches).toHaveLength(1)
      expect(patches[0]).toMatchObject({ projectId: null, expectedUpdatedAt: T2 })
      expect(patches[0]).not.toHaveProperty('workspaceId')
      expect(JSON.stringify(patches[0].conditions)).toContain('ACME FINAL')

      // Toggling now submits the saved revision (T4) and adopts the
      // server-returned rule (new revision T5).
      await page.getByRole('button', { name: 'Disable rule' }).click()
      await page.getByRole('button', { name: 'Enable rule' }).waitFor()
      expect(patches[1]).toEqual({ isActive: false, expectedUpdatedAt: T4 })

      // Deleting submits T5, the revision returned by the toggle.
      await page.getByRole('button', { name: 'Delete rule' }).click()
      await page.waitForFunction(() => !document.body.innerText.includes('ACME FINAL'))
      expect(deletes).toHaveLength(1)
      expect(deletes[0]).toContain(`expectedUpdatedAt=${encodeURIComponent(T5)}`)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })
})
