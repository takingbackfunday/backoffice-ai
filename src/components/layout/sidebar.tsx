import { auth } from '@clerk/nextjs/server'
import { getUserBusinessType } from '@/lib/business-type'
import { globalIaV2Enabled, reviewPilotEnabled } from '@/lib/domain/review-pilot'
import { SidebarClient } from './sidebar-client'

// Resolve the navigation identity on the server so SSR and hydration render
// the same IA instead of flashing the legacy sidebar before preferences load.
export async function Sidebar() {
  const { userId } = await auth()
  if (!userId) {
    return <SidebarClient businessType={null} reviewEnabled={false} globalIaV2={false} />
  }

  const businessType = await getUserBusinessType(userId)
  return (
    <SidebarClient
      businessType={businessType}
      reviewEnabled={reviewPilotEnabled()}
      globalIaV2={globalIaV2Enabled()}
    />
  )
}
