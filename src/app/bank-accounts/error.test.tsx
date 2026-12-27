import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import BankAccountsError from './error'

describe('BankAccountsError route boundary', () => {
  it('offers retry and reload instead of leaving stale figures as current', () => {
    const html = renderToStaticMarkup(
      <BankAccountsError error={new Error('render failed')} reset={vi.fn()} />,
    )
    expect(html).toContain('Could not load bank accounts')
    expect(html).toContain('Your saved changes are safe.')
    expect(html).toContain('This page may be out of date.')
    expect(html).toContain('Try again')
    expect(html).toContain('Reload page')
    expect(html).toContain('role="alert"')
  })
})
