import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}))

import { ReviewCardRenderer } from './review-card-renderer'

const card = {
  reviewId: 'review-1',
  itemKey: 'rent_credit:tx-1',
  itemType: 'RENT_CREDIT_EXCEPTION',
  title: 'Review 2026-12',
  summary: 'Status UNPAID. Open the review for the full detail.',
  facts: ['Fact one'],
}

// T23: a complete card renders read-only preview + deep link; an
// interrupted stream degrades to text + link; invalid payloads render nothing.
describe('ReviewCardRenderer (T23, HA-U7)', () => {
  it('renders a complete card with a rebuilt deep link and accessible text', () => {
    const html = renderToStaticMarkup(<ReviewCardRenderer card={card} complete />)
    expect(html).toContain('data-state="complete"')
    expect(html).toContain('Review 2026-12')
    expect(html).toContain('Status UNPAID')
    expect(html).toContain('Fact one')
    expect(html).toContain('href="/review/review-1?item=rent_credit%3Atx-1"')
    expect(html).toContain('min-h-[44px]')
    expect(html).toContain('text-sm')
    expect(html).toContain('aria-label="Review 2026-12"')
    expect(html).not.toContain('href="javascript:')
  })

  it('degrades cleanly to text + link when the stream is interrupted', () => {
    const html = renderToStaticMarkup(<ReviewCardRenderer card={card} complete={false} />)
    expect(html).toContain('data-state="degraded"')
    expect(html).toContain('Review 2026-12')
    expect(html).toContain('href="/review/review-1?item=rent_credit%3Atx-1"')
    // No facts or card chrome while degraded.
    expect(html).not.toContain('Fact one')
    expect(html).not.toContain('<article')
  })

  it('renders nothing for unvalidated payloads', () => {
    expect(renderToStaticMarkup(<ReviewCardRenderer card={null} complete />)).toBe('')
    expect(renderToStaticMarkup(<ReviewCardRenderer card={{ reviewId: '', href: 'javascript:alert(1)' }} complete />)).toBe('')
    expect(renderToStaticMarkup(<ReviewCardRenderer card={{ ...card, title: '' }} complete />)).toBe('')
  })
})
