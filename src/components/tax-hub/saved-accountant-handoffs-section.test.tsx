import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  SavedAccountantHandoffsView,
  savedHandoffAutoLabel,
  SAVED_HANDOFF_NON_STATEMENT_WARNING,
  type SavedAccountantHandoff,
} from './saved-accountant-handoffs-section'

const WARNING = 'Unclassified workbook totals — not classified financial-statement figures, bank reconciliation, or statement tie-out (v2).'

function handoff(over: Partial<SavedAccountantHandoff> = {}): SavedAccountantHandoff {
  return {
    id: 'snap-1',
    revision: 1,
    autoLabel: '2026-01-01 → 2026-01-31 · v1',
    label: null,
    scope: { dateFrom: '2026-01-01', dateTo: '2026-01-31' },
    rowCount: 40,
    builderVersion: 'h2b-1',
    createdAt: '2026-12-29T10:00:00.000Z',
    ...over,
  }
}

function render(
  props: Partial<Parameters<typeof SavedAccountantHandoffsView>[0]> = {},
): string {
  return renderToStaticMarkup(
    <SavedAccountantHandoffsView items={[]} loading={false} error={null} {...props} />,
  )
}

function expectNoDeleteOrEditButtons(html: string) {
  expect(html.match(/<button/g) ?? []).toHaveLength(0)
  expect(html).not.toContain('Delete')
  expect(html).not.toContain('Edit')
}

describe('SavedAccountantHandoffsView', () => {
  it('renders saved versions newest first with auto-labels, free-text label, scope summary, warning, and exact download hrefs', () => {
    const v2 = handoff({
      id: 'snap/2',
      revision: 2,
      autoLabel: '2026-01-01 → 2026-01-31 · v2',
      label: 'Year-end 2026 handoff',
      scope: { dateFrom: '2026-01-01', dateTo: '2026-01-31', businessOnly: true },
      rowCount: 42,
      createdAt: '2026-12-30T10:00:00.000Z',
    })
    const v1 = handoff()
    const html = render({ items: [v2, v1] })

    expect(html).toContain('rounded-lg border bg-card p-4')
    expect(html).toContain('Saved accountant handoffs')
    expect(html).toContain(WARNING)
    expect(SAVED_HANDOFF_NON_STATEMENT_WARNING).toBe(WARNING)

    // Server order is newest first: v2 renders before v1.
    expect(html.indexOf('· v2')).toBeLessThan(html.indexOf('· v1'))
    expect(html).toContain('2026-01-01 → 2026-01-31 · v2')
    expect(html).toContain('2026-01-01 → 2026-01-31 · v1')

    // Optional owner free-text label shown only where present.
    expect(html).toContain('Year-end 2026 handoff')
    expect(html.match(/Year-end 2026 handoff/g) ?? []).toHaveLength(1)

    // Scope summary: rows, businessOnly badge only when true, builderVersion, date.
    expect(html).toContain('42 rows')
    expect(html).toContain('40 rows')
    expect(html.match(/Business only/g) ?? []).toHaveLength(1)
    expect(html).toContain('Builder h2b-1')
    expect(html).toContain('2026-12-30')
    expect(html).toContain('2026-12-29')

    // Exact download hrefs, with the id URI-encoded.
    expect(html).toContain('href="/api/finance/accountant-export/saved/snap%2F2"')
    expect(html).toContain('href="/api/finance/accountant-export/saved/snap-1"')
    expect(html.match(/Download \.xlsx/g) ?? []).toHaveLength(2)

    expectNoDeleteOrEditButtons(html)
  })

  it('derives the auto-label from scope dates when the server sends none', () => {
    const item = handoff({
      revision: 3,
      autoLabel: null,
      scope: { dateFrom: '2026-02-01', dateTo: '2026-02-28' },
    })
    expect(savedHandoffAutoLabel(item)).toBe('2026-02-01 → 2026-02-28 · v3')
    const html = render({ items: [{ ...item, id: 'snap-3' }] })
    expect(html).toContain('2026-02-01 → 2026-02-28 · v3')
    expect(html).toContain('href="/api/finance/accountant-export/saved/snap-3"')
    expectNoDeleteOrEditButtons(html)
  })

  it('shows a loading state, without the empty copy', () => {
    const html = render({ items: null, loading: true })
    expect(html).toContain('Saved accountant handoffs')
    expect(html).toContain(WARNING)
    expect(html).toContain('Loading saved accountant handoffs…')
    expect(html).not.toContain('No saved accountant handoffs yet.')
    expectNoDeleteOrEditButtons(html)
  })

  it('shows the explicit empty state when there are no saved versions', () => {
    const html = render({ items: [] })
    expect(html).toContain(WARNING)
    expect(html).toContain('No saved accountant handoffs yet.')
    expect(html).not.toContain('Loading saved accountant handoffs')
    expectNoDeleteOrEditButtons(html)
  })

  it('shows an explicit error state and never the empty copy', () => {
    const html = render({ items: null, loading: false, error: 'Could not load saved accountant handoffs.' })
    expect(html).toContain(WARNING)
    expect(html).toContain('role="alert"')
    expect(html).toContain('Could not load saved accountant handoffs.')
    expect(html).not.toContain('No saved accountant handoffs yet.')
    expectNoDeleteOrEditButtons(html)

    // Error wins even if a stale/empty list is present alongside it.
    const withItems = render({ items: [], loading: false, error: 'Could not load saved accountant handoffs.' })
    expect(withItems).toContain('Could not load saved accountant handoffs.')
    expect(withItems).not.toContain('No saved accountant handoffs yet.')
  })
})
