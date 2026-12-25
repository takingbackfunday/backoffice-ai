import { auth } from '@clerk/nextjs/server'
import { unstable_rethrow } from 'next/navigation'
import { getUserBusinessType } from '@/lib/business-type'
import { globalIaV2Enabled, reviewPilotEnabled } from '@/lib/domain/review-pilot'
import { logger } from '@/lib/log'
import { propertyAccountingEnabled } from '@/lib/tax-close/property-accounting'
import { SidebarClient } from './sidebar-client'

// Resolve the navigation identity on the server so SSR and hydration render
// the same IA instead of flashing the legacy sidebar before preferences load.
export async function Sidebar({ projectHubHref }: { projectHubHref?: string } = {}) {
  let userId: string | null = null
  try {
    const session = await auth()
    userId = session.userId
  } catch (error) {
    unstable_rethrow(error)
    logger.warn('sidebar', 'auth resolution failed', {
      error: error instanceof Error ? error.message : String(error),
    })
    return <SidebarClient businessType={null} reviewEnabled={false} globalIaV2={false} />
  }

  if (!userId) {
    return <SidebarClient businessType={null} reviewEnabled={false} globalIaV2={false} />
  }

  let businessType: Awaited<ReturnType<typeof getUserBusinessType>> = null
  try {
    businessType = await getUserBusinessType(userId)
  } catch (error) {
    unstable_rethrow(error)
    logger.warn('sidebar', 'business type resolution failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }

  return (
    <SidebarClient
      businessType={businessType}
      projectHubHref={projectHubHref}
      reviewEnabled={reviewPilotEnabled()}
      globalIaV2={globalIaV2Enabled()}
      propertyAccountingEnabled={businessType === 'property' && propertyAccountingEnabled()}
    />
  )
}
