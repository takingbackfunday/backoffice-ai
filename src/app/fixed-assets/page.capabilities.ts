import type { PageCapability } from '@/lib/agent/site-capabilities-types'

export const capability: PageCapability = {
  route: '/fixed-assets',
  title: 'Fixed assets',
  purpose: 'Maintain the per-property fixed-asset register: MACRS classes, placed-in-service basis, recommended schedules, attended promotion of ledger lines, monthly depreciation posting, disposals and legacy conversion.',
  jobsToBeDone: [
    'Create and edit fixed assets (land, buildings, personal property) with preparer elections',
    'Preview the recommended MACRS schedule and mid-quarter test for an asset',
    'Promote capitalized repair ledger lines into a new asset',
    'Post monthly/annual depreciation and record disposals',
    'Convert legacy balance items into register assets once per property',
  ],
  deepLinks: {
    'asset-register': 'The asset table; select a row for detail, sources, entries and the recommended schedule',
    'post-depreciation': 'Post a year of depreciation from the selected asset panel',
  },
  reads: ['FixedAsset', 'FixedAssetSource', 'DepreciationEntry', 'Workspace', 'Category'],
  writes: ['FixedAsset', 'FixedAssetSource', 'DepreciationEntry', 'Transaction', 'TransactionSplit'],
  relatedRoutes: ['/tax', '/financial-statements', '/mileage'],
}
