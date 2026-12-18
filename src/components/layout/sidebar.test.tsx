import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getUserBusinessType: vi.fn(),
  reviewPilotEnabled: vi.fn(),
  globalIaV2Enabled: vi.fn(),
  pathname: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/business-type', () => ({ getUserBusinessType: mocks.getUserBusinessType }))
vi.mock('@/lib/domain/review-pilot', () => ({
  reviewPilotEnabled: mocks.reviewPilotEnabled,
  globalIaV2Enabled: mocks.globalIaV2Enabled,
}))
vi.mock('next/navigation', () => ({ usePathname: mocks.pathname }))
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
})
