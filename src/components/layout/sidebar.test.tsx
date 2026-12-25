import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getUserBusinessType: vi.fn(),
  reviewPilotEnabled: vi.fn(),
  globalIaV2Enabled: vi.fn(),
  pathname: vi.fn(),
  warn: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/business-type', () => ({ getUserBusinessType: mocks.getUserBusinessType }))
vi.mock('@/lib/log', () => ({ logger: { warn: mocks.warn } }))
vi.mock('@/lib/domain/review-pilot', () => ({
  reviewPilotEnabled: mocks.reviewPilotEnabled,
  globalIaV2Enabled: mocks.globalIaV2Enabled,
}))
vi.mock('next/navigation', async () => {
  const actual = await vi.importActual<typeof import('next/navigation')>('next/navigation')
  return { ...actual, usePathname: mocks.pathname }
})
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
  useLinkStatus: () => ({ pending: false }),
}))

import { Sidebar } from './sidebar'

const COMMON_HREFS = ['/transactions', '/receipts', '/upload', '/bank-accounts', '/settings'] as const

function activeHrefs(html: string): string[] {
  return (html.match(/<a\b[^>]*>/g) ?? [])
    .filter((tag) => tag.includes('aria-current="page"'))
    .map((tag) => tag.match(/href="([^"]+)"/)?.[1] ?? '')
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1' })
  mocks.getUserBusinessType.mockResolvedValue('property')
  mocks.reviewPilotEnabled.mockReturnValue(true)
  mocks.globalIaV2Enabled.mockReturnValue(true)
  // A plain My-finances route: shared links always render, while both
  // disclosures stay closed unless a test targets an active child route.
  mocks.pathname.mockReturnValue('/transactions')
  vi.stubEnv('PROPERTY_ACCOUNTING_ENABLED', '0')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Sidebar first-render navigation', () => {
  it('server-renders the shared My finances IA and saved business-type links immediately', async () => {
    const html = renderToStaticMarkup(await Sidebar())

    expect(mocks.getUserBusinessType).toHaveBeenCalledWith('owner-1')
    expect(html).toContain('Review')
    expect(html).toContain('My finances')
    expect(html).toContain('Activity')
    expect(html).toContain('href="/review"')
    expect(html).toContain('href="/activity"')
    expect(html).toContain('Properties')
    expect(html).toContain('href="/portfolio"')
    expect(html).toContain('href="/vendors"')
    expect(html).not.toContain('View Finances')
    expect(html).not.toContain('More Options')
    // Reports & tax is closed on this route, so its links unmount.
    expect(html).toContain('Reports &amp; tax')
    expect(html).not.toContain('href="/tax"')
    expect(html).not.toContain('href="/pivot"')
  })

  it('uses the same My finances IA when both server flags are off', async () => {
    mocks.reviewPilotEnabled.mockReturnValue(false)
    mocks.globalIaV2Enabled.mockReturnValue(false)

    const html = renderToStaticMarkup(await Sidebar())

    expect(html).toContain('My finances')
    expect(html).toContain('href="/portfolio"')
    expect(html).not.toContain('View Finances')
    expect(html).not.toContain('More Options')
    expect(html).not.toContain('href="/activity"')
    expect(html).not.toContain('href="/review"')
  })

  it('renders the signed-out fallback when auth fails', async () => {
    mocks.auth.mockRejectedValue(new Error('auth unavailable'))
    mocks.pathname.mockReturnValue('/projects')

    const html = renderToStaticMarkup(await Sidebar())

    expect(mocks.warn).toHaveBeenCalledWith('sidebar', expect.any(String), expect.any(Object))
    expect(mocks.getUserBusinessType).not.toHaveBeenCalled()
    expect(html).toContain('My finances')
    expect(html).toContain('href="/projects"')
    expect(html).not.toContain('View Finances')
    expect(html).not.toContain('More Options')
    expect(html).not.toContain('href="/review"')
    expect(html).not.toContain('href="/activity"')
    expect(html).not.toContain('href="/studio"')
    expect(html).not.toContain('href="/portfolio"')
  })

  it('renders generic navigation with active flags when business-type resolution fails', async () => {
    mocks.getUserBusinessType.mockRejectedValue(new Error('preferences unavailable'))
    mocks.pathname.mockReturnValue('/projects')

    const html = renderToStaticMarkup(await Sidebar())

    expect(mocks.warn).toHaveBeenCalledWith('sidebar', expect.any(String), expect.any(Object))
    expect(mocks.reviewPilotEnabled).toHaveBeenCalled()
    expect(mocks.globalIaV2Enabled).toHaveBeenCalled()
    expect(html).toContain('Review')
    expect(html).toContain('My finances')
    expect(html).toContain('Activity')
    expect(html).toContain('href="/review"')
    expect(html).toContain('href="/activity"')
    expect(html).toContain('Projects')
    expect(html).toContain('href="/projects"')
    expect(html).not.toContain('Properties')
    expect(html).not.toContain('href="/studio"')
    expect(html).not.toContain('href="/portfolio"')
    expect(html).not.toContain('href="/vendors"')
  })

  it('rethrows Next.js dynamic server usage signals during static rendering', async () => {
    const dynamicError = Object.assign(new Error('Dynamic server usage'), { digest: 'DYNAMIC_SERVER_USAGE' })
    mocks.auth.mockRejectedValue(dynamicError)

    await expect(Sidebar()).rejects.toBe(dynamicError)
    expect(mocks.warn).not.toHaveBeenCalled()
  })

  it('hides Review but keeps My finances and Activity with mixed flags', async () => {
    mocks.reviewPilotEnabled.mockReturnValue(false)
    mocks.globalIaV2Enabled.mockReturnValue(true)

    const html = renderToStaticMarkup(await Sidebar())

    expect(html).not.toContain('Review')
    expect(html).not.toContain('href="/review"')
    expect(html).toContain('My finances')
    expect(html).toContain('Activity')
    expect(html).toContain('href="/activity"')
  })

  it.each([
    ['freelance', '/studio', ['/portfolio', '/vendors']],
    ['property', '/portfolio', ['/studio']],
    ['personal', '/dashboard', ['/studio', '/portfolio', '/vendors']],
  ] as const)('puts the %s home first and keeps everyday links visible', async (profile, home, absent) => {
    mocks.getUserBusinessType.mockResolvedValue(profile)
    const html = renderToStaticMarkup(await Sidebar())
    expect(html.match(/<a\b[^>]*href="([^"]+)"/)?.[1]).toBe(home)
    for (const href of absent) expect(html).not.toContain(`href="${href}"`)
    for (const href of COMMON_HREFS) expect(html).toContain(`href="${href}"`)
  })

  it('keeps freelance vendors accessible in Organize on vendor detail pages', async () => {
    mocks.getUserBusinessType.mockResolvedValue('freelance')
    mocks.pathname.mockReturnValue('/vendors/vendor-1')
    const html = renderToStaticMarkup(await Sidebar())
    expect(activeHrefs(html)).toEqual(['/vendors'])
    expect(html).toContain('href="/payees"')
  })

  it('highlights the matching hub for project details, and Projects for other historical types', async () => {
    mocks.pathname.mockReturnValue('/projects/example/units')
    expect(activeHrefs(renderToStaticMarkup(await Sidebar({ projectHubHref: '/portfolio' })))).toEqual(['/portfolio'])
    mocks.getUserBusinessType.mockResolvedValue('freelance')
    expect(activeHrefs(renderToStaticMarkup(await Sidebar({ projectHubHref: '/portfolio' })))).toEqual(['/projects'])
  })

  it('nests Projects under Organize for personal and unmounts it while Organize is closed', async () => {
    mocks.getUserBusinessType.mockResolvedValue('personal')

    mocks.pathname.mockReturnValue('/review')
    const closed = renderToStaticMarkup(await Sidebar())
    expect(closed).toContain('Organize')
    expect(closed).toContain('href="/dashboard"')
    expect(closed).not.toContain('href="/projects"')

    mocks.pathname.mockReturnValue('/projects')
    const open = renderToStaticMarkup(await Sidebar())
    expect(open).toContain('Projects')
    expect(open).toContain('href="/projects"')
  })

  it('shows Fixed Assets and Mileage only for property when PROPERTY_ACCOUNTING_ENABLED=1', async () => {
    vi.stubEnv('PROPERTY_ACCOUNTING_ENABLED', '1')

    mocks.getUserBusinessType.mockResolvedValue('property')
    mocks.pathname.mockReturnValue('/mileage')
    const propertyHtml = renderToStaticMarkup(await Sidebar())
    expect(propertyHtml).toContain('Reports &amp; tax')
    for (const [label, href] of [
      ['Tax Hub', '/tax'],
      ['Pivot Table', '/pivot'],
      ['Fixed Assets', '/fixed-assets'],
      ['Mileage', '/mileage'],
    ] as const) {
      expect(propertyHtml).toContain(label)
      expect(propertyHtml).toContain(`href="${href}"`)
    }

    mocks.getUserBusinessType.mockResolvedValue('freelance')
    mocks.pathname.mockReturnValue('/pivot')
    const freelanceHtml = renderToStaticMarkup(await Sidebar())
    expect(freelanceHtml).toContain('href="/tax"')
    expect(freelanceHtml).toContain('href="/pivot"')
    expect(freelanceHtml).not.toContain('href="/fixed-assets"')
    expect(freelanceHtml).not.toContain('href="/mileage"')

    vi.stubEnv('PROPERTY_ACCOUNTING_ENABLED', '0')
    mocks.getUserBusinessType.mockResolvedValue('property')
    mocks.pathname.mockReturnValue('/tax')
    const disabledHtml = renderToStaticMarkup(await Sidebar())
    expect(disabledHtml).toContain('href="/tax"')
    expect(disabledHtml).toContain('href="/pivot"')
    expect(disabledHtml).not.toContain('href="/fixed-assets"')
    expect(disabledHtml).not.toContain('href="/mileage"')
  })

  it('marks exactly one link current for nested routes', async () => {
    const cases = [
      { pathname: '/tax-close/abc', activeHref: '/tax', propertyAccounting: false },
      { pathname: '/mileage', activeHref: '/mileage', propertyAccounting: true },
      { pathname: '/review/abc', activeHref: '/review', propertyAccounting: false },
      { pathname: '/accounts/new', activeHref: '/bank-accounts', propertyAccounting: false },
    ] as const

    for (const { pathname, activeHref, propertyAccounting } of cases) {
      vi.stubEnv('PROPERTY_ACCOUNTING_ENABLED', propertyAccounting ? '1' : '0')
      mocks.pathname.mockReturnValue(pathname)
      const html = renderToStaticMarkup(await Sidebar())
      expect(activeHrefs(html)).toEqual([activeHref])
    }
  })
})
