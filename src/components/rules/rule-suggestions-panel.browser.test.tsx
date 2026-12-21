import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

// Exercise the raw Prisma shape, without the compatibility alias: the stored
// RuleSuggestion has projectId plus the legacy workspaceName column (no
// projectName, no workspaceId).
const persistedSuggestion = {
  id: 'suggestion-1',
  userId: 'user-1',
  status: 'PENDING',
  conditions: { all: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
  categoryName: 'Software',
  categoryId: 'cat-1',
  payeeName: null,
  payeeId: null,
  projectId: 'proj-1',
  workspaceName: 'Northwind Studio',
  confidence: 'high',
  impact: 'medium',
  reasoning: 'Repeated ACME charges map to Software for this client.',
  matchCount: 3,
  totalAmount: 120.5,
  sourceEdits: [],
}

const projects = [
  { id: 'proj-1', name: 'Northwind Studio', type: 'CLIENT', accountingRole: 'STANDARD', isActive: true },
  { id: 'proj-2', name: 'Other Client', type: 'CLIENT', accountingRole: 'STANDARD', isActive: true },
]

const categoryGroups = [{ id: 'g1', name: 'Expenses', categories: [{ id: 'cat-1', name: 'Software' }] }]

describe('persisted rule suggestion display in Chrome', () => {
  it('shows the assignment from projectId when the suggestion has no workspaceId', { timeout: 30_000 }, async () => {
    const js = await build({ write: false, bundle: true, jsx: 'automatic', platform: 'browser',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import { createRoot } from 'react-dom/client'
        import { AssignmentLabelProvider } from '@/components/assignment-label'
        import { RuleSuggestionsPanel } from '@/components/rules/rule-suggestions-panel'
        createRoot(document.getElementById('root')).render(
          <AssignmentLabelProvider value="Assigned to" businessType="freelance">
            <RuleSuggestionsPanel
              suggestions={[${JSON.stringify(persistedSuggestion)}]}
              categoryGroups={${JSON.stringify(categoryGroups)}}
              payees={[]}
              projects={${JSON.stringify(projects)}}
              accounts={[]}
              onAccepted={() => {}}
              onIgnoreAll={() => {}}
              showToast={() => {}}
            />
          </AssignmentLabelProvider>
        )
      ` } })
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
      page.setDefaultTimeout(8000)
      const errors: Error[] = []
      page.on('pageerror', error => errors.push(error))
      await page.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' })
        if (url.pathname === '/api/rules/preview') return route.fulfill({ json: { data: [], meta: { matchCount: 0 } } })
        return route.fulfill({ json: { data: null } })
      })
      await page.goto('http://localhost/')
      await page.addScriptTag({ content: js.outputFiles?.[0]?.text ?? '' })

      await page.getByText('1 rule suggestion from your recent edits').waitFor()
      const assignmentSelect = page.getByLabel('Assigned to', { exact: true })
      await assignmentSelect.waitFor()
      expect(await assignmentSelect.inputValue()).toBe('proj-1')
      expect(await assignmentSelect.locator('option:checked').textContent()).toBe('Northwind Studio')
      expect(await page.getByTestId('rule-assignment-warning').count()).toBe(0)
      await assignmentSelect.selectOption('proj-2')
      const accepted = page.waitForRequest('**/api/rules/suggestions/suggestion-1')
      await page.getByRole('button', { name: 'Accept', exact: true }).click()
      // Canonical request: projectId only — the legacy workspaceId alias is
      // no longer sent by the UI (the server still dual-accepts it).
      const acceptedBody = (await accepted).postDataJSON() as Record<string, unknown>
      expect(acceptedBody).toMatchObject({ projectId: 'proj-2' })
      expect(acceptedBody).not.toHaveProperty('workspaceId')
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })
})
