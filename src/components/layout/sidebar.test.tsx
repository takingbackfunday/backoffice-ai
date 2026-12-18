import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
}))

import { Sidebar } from './sidebar'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1' })
  mocks.getUserBusinessType.mockResolvedValue('property')
  mocks.reviewPilotEnabled.mockReturnValue(true)
  mocks.globalIaV2Enabled.mockReturnValue(true)
  mocks.pathname.mockReturnValue('/activity')
})

describe('Sidebar first-render navigation', () => {
  it('server-renders the final v2 IA and saved business-type links immediately', async () => {
    const html = renderToStaticMarkup(await Sidebar())

    expect(mocks.getUserBusinessType).toHaveBeenCalledWith('owner-1')
    expect(html).toContain('Review')
    expect(html).toContain('My finances')
    expect(html).toContain('Activity')
    expect(html).toContain('href="/review"')
    expect(html).toContain('href="/activity"')
    expect(html).toContain('Properties')
    expect(html).toContain('href="/portfolio"')
    expect(html).not.toContain('View Finances')
    expect(html).not.toContain('Import Transactions')
  })

  it('uses the legacy IA only when the server flags disable v2', async () => {
    mocks.reviewPilotEnabled.mockReturnValue(false)
    mocks.globalIaV2Enabled.mockReturnValue(false)
    mocks.pathname.mockReturnValue('/dashboard')

    const html = renderToStaticMarkup(await Sidebar())

    expect(html).toContain('View Finances')
    expect(html).toContain('Import Transactions')
    expect(html).not.toContain('My finances')
    expect(html).not.toContain('href="/activity"')
    expect(html).not.toContain('href="/review"')
  })

  it('renders the signed-out fallback when auth fails', async () => {
    mocks.auth.mockRejectedValue(new Error('auth unavailable'))

    const html = renderToStaticMarkup(await Sidebar())

    expect(mocks.warn).toHaveBeenCalledWith('sidebar', expect.any(String), expect.any(Object))
    expect(mocks.getUserBusinessType).not.toHaveBeenCalled()
    expect(html).toContain('View Finances')
    expect(html).toContain('Import Transactions')
    expect(html).not.toContain('My finances')
    expect(html).not.toContain('href="/review"')
    expect(html).not.toContain('href="/activity"')
  })

  it('renders generic navigation with active flags when business-type resolution fails', async () => {
    mocks.getUserBusinessType.mockRejectedValue(new Error('preferences unavailable'))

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
})
