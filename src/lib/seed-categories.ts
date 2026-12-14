import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import type { StatementRole } from '@/lib/financial-statements/types'
import type { BusinessType } from '@/lib/business-type'

export type { BusinessType } from '@/lib/business-type'

type SeedDb = {
  categoryGroup: {
    deleteMany(args?: Prisma.CategoryGroupDeleteManyArgs): Promise<{ count: number }>
    createMany(args: Prisma.CategoryGroupCreateManyArgs): Promise<{ count: number }>
  }
  category: {
    createMany(args: Prisma.CategoryCreateManyArgs): Promise<{ count: number }>
  }
}

/**
 * Statement roles seeded on the "Transfers & non-deductible" and personal
 * "Savings / Debt / Transfers" categories (SDD §2). Keyed by category name;
 * the personal taxonomy reuses several of the same names with the same
 * meaning. Existing users pick these up through the assisted suggestions
 * (§3.3), which are never auto-applied.
 */
const CATEGORY_STATEMENT_ROLES: Record<string, StatementRole> = {
  // Transfers & non-deductible
  'Account transfer': 'TRANSFER',
  'Credit card payment': 'CARD_PAYMENT',
  "Owner's draw / distribution": 'OWNER_DRAW',
  'Personal expenses (non-deductible)': 'OWNER_DRAW',
  'Loan principal repayment': 'LOAN_PRINCIPAL',
  'Security deposit held': 'DEPOSIT_HELD',
  'Security deposit returned': 'DEPOSIT_RETURNED',
  'Owner contribution': 'OWNER_CONTRIBUTION',
  'Loan proceeds': 'LOAN_PROCEEDS',
  'Capital improvement / asset purchase': 'CAPITAL_PURCHASE',
  // Personal savings
  'Emergency fund': 'TRANSFER',
  '401(k) / IRA contribution': 'TRANSFER',
  'Brokerage / stocks': 'TRANSFER',
  'Crypto': 'TRANSFER',
  'Other savings': 'TRANSFER',
  // Personal debt payments
  'Student loan payment': 'LOAN_PRINCIPAL',
  'Car loan payment': 'LOAN_PRINCIPAL',
  'Personal loan payment': 'LOAN_PRINCIPAL',
  // Personal transfers
  'Cash withdrawal': 'OWNER_DRAW',
}

interface GroupDef {
  group: string
  scheduleRef: string    // "C" | "E" | "C,E" | "none"
  taxType: string        // "income" | "expense" | "non_deductible"
  categories: string[]
}

const ALL_CATEGORIES: GroupDef[] = [
  // ── INCOME ──────────────────────────────────────────────────────
  {
    group: 'Gross receipts / sales',
    scheduleRef: 'C',
    taxType: 'income',
    categories: [
      'Service revenue',
      'Product sales',
      'Commissions earned',
      'Refunds & returns (contra)',
    ],
  },
  {
    group: 'Other business income',
    scheduleRef: 'C',
    taxType: 'income',
    categories: [
      'Interest income',
      'Dividend income',
      'Royalties',
      'Miscellaneous income',
    ],
  },
  {
    group: 'Rental income',
    scheduleRef: 'E',
    taxType: 'income',
    categories: [
      'Rents received',
      'Late fees collected',
      'Security deposit forfeited',
      'Laundry / vending income',
    ],
  },

  // ── SHARED EXPENSES (Sch C freelance + Sch E property) ─────────
  {
    group: 'Advertising',
    scheduleRef: 'C,E',
    taxType: 'expense',
    categories: [
      'Listing sites & vacancy ads',
      'Online ads (Google, Meta)',
      'Signage & displays',
      'Print & direct mail',
      'Website & SEO',
    ],
  },
  {
    group: 'Insurance',
    scheduleRef: 'C,E',
    taxType: 'expense',
    categories: [
      'Landlord / rental dwelling policy',
      'General liability',
      'Flood / earthquake',
      'Property insurance',
      'Workers\' compensation',
      'Professional liability / E&O',
      'Business interruption',
    ],
  },
  {
    group: 'Legal & other professional fees',
    scheduleRef: 'C,E',
    taxType: 'expense',
    categories: [
      'Legal fees',
      'Accounting & bookkeeping',
      'Tax preparation',
      'Eviction / collections legal',
      'Registered agent fees',
      'Real estate services',
      'Consulting fees',
    ],
  },
  {
    group: 'Repairs',
    scheduleRef: 'C,E',
    taxType: 'expense',
    categories: [
      'General repairs',
      'Plumbing',
      'Electrical',
      'HVAC',
      'Appliance repair',
      'Painting & cosmetic',
      'Flooring',
    ],
  },
  {
    group: 'Supplies',
    scheduleRef: 'C,E',
    taxType: 'expense',
    categories: [
      'Maintenance supplies',
      'Cleaning supplies',
      'Tools & small equipment',
      'Safety supplies',
    ],
  },
  {
    group: 'Taxes',
    scheduleRef: 'C,E',
    taxType: 'expense',
    categories: [
      'Property tax',
      'State & local business taxes',
      'Business licenses & permits',
      'Payroll taxes (employer share)',
      'Franchise tax',
    ],
  },
  {
    group: 'Utilities',
    scheduleRef: 'C,E',
    taxType: 'expense',
    categories: [
      'Electric & gas',
      'Water & sewer',
      'Telephone & mobile',
      'Internet service',
      'Trash / recycling',
    ],
  },
  {
    group: 'Depreciation & Section 179',
    scheduleRef: 'C,E',
    taxType: 'expense',
    categories: [
      'Residential rental property (27.5 yr)',
      'Appliances & fixtures (rental)',
      'Furniture & fixtures',
      'Vehicles (depreciation portion)',
      'Computer & electronics',
      'Machinery & equipment',
      'Leasehold improvements',
    ],
  },
  {
    group: 'Office expense',
    scheduleRef: 'C,E',
    taxType: 'expense',
    categories: [
      'Office supplies & stationery',
      'Postage & shipping',
      'Printing & copying',
    ],
  },

  // ── SCHEDULE C ONLY (freelance / sole proprietor) ──────────────
  {
    group: 'Car & truck expenses',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'Gas & fuel',
      'Parking & tolls',
      'Repairs & maintenance (vehicle)',
      'Insurance (vehicle)',
      'Lease payments (vehicle)',
      'Mileage (standard rate)',
    ],
  },
  {
    group: 'Commissions & fees',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'Sales commissions paid',
      'Platform / marketplace fees',
      'Referral fees',
      'Payment processing fees',
    ],
  },
  {
    group: 'Contract labor',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'Freelancers / 1099 contractors',
      'Subcontractors',
      'Temp agency workers',
    ],
  },
  {
    group: 'Employee benefit programs',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'Health insurance (employees)',
      'Retirement plan contributions',
      'Education & tuition assistance',
      'Other fringe benefits',
    ],
  },
  {
    group: 'Pension & profit-sharing plans',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'SEP-IRA contributions',
      'SIMPLE IRA contributions',
      'Solo 401(k) contributions',
    ],
  },
  {
    group: 'Rent — vehicles & equipment',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'Equipment rental',
      'Vehicle lease payments',
    ],
  },
  {
    group: 'Rent — business property',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'Office / workspace rent',
      'Coworking membership',
      'Storage / warehouse',
    ],
  },
  {
    group: 'Meals (50% deductible)',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'Business meals with clients',
      'Business meals while traveling',
      'Team / employee meals',
    ],
  },
  {
    group: 'Wages',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'Salaries & wages',
      'Bonuses',
      'Commissions (to employees)',
      'Overtime',
    ],
  },
  {
    group: 'Business use of home',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'Home office (simplified method)',
      'Home office (actual expenses)',
    ],
  },
  {
    group: 'Other business expenses',
    scheduleRef: 'C',
    taxType: 'expense',
    categories: [
      'Software & SaaS subscriptions',
      'Bank & wire fees',
      'Education & training',
      'Dues & memberships',
      'Charitable contributions (business)',
      'Bad debts',
    ],
  },

  // ── SCHEDULE E ONLY (rental property) ──────────────────────────
  {
    group: 'Auto & travel',
    scheduleRef: 'E',
    taxType: 'expense',
    categories: [
      'Gas & fuel',
      'Parking & tolls',
      'Mileage (standard rate)',
      'Car rental',
      'Airfare',
      'Lodging',
      'Ground transportation',
      'Vehicle repairs & maintenance',
      'Auto insurance',
    ],
  },
  {
    group: 'Cleaning & maintenance',
    scheduleRef: 'E',
    taxType: 'expense',
    categories: [
      'Turnover cleaning',
      'Regular cleaning service',
      'Pest control',
      'Snow removal',
      'Carpet / floor cleaning',
    ],
  },
  {
    group: 'Commissions',
    scheduleRef: 'E',
    taxType: 'expense',
    categories: [
      'Leasing commissions',
      'Referral fees',
      'Finder\'s fees',
      'Tenant placement fees',
    ],
  },
  {
    group: 'Management fees',
    scheduleRef: 'E',
    taxType: 'expense',
    categories: [
      'Property management company',
      'Leasing agent fees',
      'On-site manager wages',
    ],
  },
  {
    group: 'Mortgage interest',
    scheduleRef: 'E',
    taxType: 'expense',
    categories: [
      'Mortgage interest (rental property)',
      'Mortgage interest (business property)',
    ],
  },
  {
    group: 'Other interest',
    scheduleRef: 'E',
    taxType: 'expense',
    categories: [
      'Business loan interest',
      'Line of credit interest',
      'Credit card interest (business)',
    ],
  },
  {
    group: 'HOA & condo fees',
    scheduleRef: 'E',
    taxType: 'expense',
    categories: [
      'HOA dues',
      'Condo association fees',
      'Special assessments',
    ],
  },
  {
    group: 'Tenant-related expenses',
    scheduleRef: 'E',
    taxType: 'expense',
    categories: [
      'Tenant screening & background checks',
      'Lease preparation',
      'Relocation / cash-for-keys',
      'Tenant improvements',
    ],
  },
  {
    group: 'Landscaping & grounds',
    scheduleRef: 'E',
    taxType: 'expense',
    categories: [
      'Lawn care & mowing',
      'Tree trimming',
      'Irrigation & sprinklers',
      'Common area maintenance',
    ],
  },
  {
    group: 'Other expenses',
    scheduleRef: 'E',
    taxType: 'expense',
    categories: [
      'Software (property management)',
      'Bank & wire fees (rental)',
      'Lock & key replacement',
      'Smoke / CO detector compliance',
      'Storage',
    ],
  },

  // ── NON-DEDUCTIBLE (always included) ───────────────────────────
  {
    group: 'Transfers & non-deductible',
    scheduleRef: 'none',
    taxType: 'non_deductible',
    categories: [
      'Account transfer',
      'Credit card payment',
      'Owner\'s draw / distribution',
      'Personal expenses (non-deductible)',
      'Loan principal repayment',
      'Loan proceeds',
      'Owner contribution',
      'Capital improvement / asset purchase',
      'Security deposit held',
      'Security deposit returned',
    ],
  },
]

// ── PERSONAL FINANCE taxonomy (entirely separate from Schedule C/E) ──────────
const PERSONAL_CATEGORIES: GroupDef[] = [
  {
    group: 'Income',
    scheduleRef: 'none',
    taxType: 'income',
    categories: [
      'Salary & wages',
      'Freelance / side income',
      'Rental income',
      'Investment income',
      'Government benefits',
      'Gifts received',
      'Other income',
    ],
  },
  {
    group: 'Housing',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Rent / mortgage',
      'Electric & gas',
      'Water & sewer',
      'Internet & cable',
      'Home insurance',
      'Repairs & maintenance',
      'Furniture & decor',
      'Cleaning services',
    ],
  },
  {
    group: 'Food & dining',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Groceries',
      'Restaurants & takeout',
      'Coffee & cafes',
      'Alcohol & bars',
      'Meal delivery',
    ],
  },
  {
    group: 'Transport',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Car payment / lease',
      'Fuel & gas',
      'Car insurance',
      'Parking & tolls',
      'Public transit',
      'Rideshare (Uber/Lyft)',
      'Car repairs & maintenance',
    ],
  },
  {
    group: 'Health',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Health insurance',
      'Doctor & specialist',
      'Dental & vision',
      'Prescriptions',
      'Therapy & mental health',
      'Gym & fitness',
    ],
  },
  {
    group: 'Shopping',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Clothing & shoes',
      'Electronics & tech',
      'Household goods',
      'Books & stationery',
      'Gifts given',
    ],
  },
  {
    group: 'Entertainment',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Streaming services',
      'Movies & concerts',
      'Hobbies & sports',
      'Games',
      'Events & experiences',
    ],
  },
  {
    group: 'Travel',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Flights',
      'Hotels & accommodation',
      'Car rental',
      'Activities & tours',
      'Travel insurance',
    ],
  },
  {
    group: 'Education',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Tuition & fees',
      'Student loan payments',
      'Books & supplies',
      'Online courses',
      'Childcare & school',
    ],
  },
  {
    group: 'Personal care',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Haircuts & salon',
      'Toiletries & cosmetics',
      'Spa & wellness',
      'Clothing care (dry cleaning)',
    ],
  },
  {
    group: 'Family & pets',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Childcare',
      'Kids\' activities',
      'Pet food & supplies',
      'Vet & pet insurance',
      'Elder care',
    ],
  },
  {
    group: 'Subscriptions',
    scheduleRef: 'none',
    taxType: 'expense',
    categories: [
      'Software & apps',
      'Memberships & clubs',
      'News & media',
      'Cloud storage',
    ],
  },
  {
    group: 'Savings & investments',
    scheduleRef: 'none',
    taxType: 'non_deductible',
    categories: [
      'Emergency fund',
      '401(k) / IRA contribution',
      'Brokerage / stocks',
      'Crypto',
      'Other savings',
    ],
  },
  {
    group: 'Debt payments',
    scheduleRef: 'none',
    taxType: 'non_deductible',
    categories: [
      'Credit card payment',
      'Student loan payment',
      'Car loan payment',
      'Personal loan payment',
    ],
  },
  {
    group: 'Transfers & other',
    scheduleRef: 'none',
    taxType: 'non_deductible',
    categories: [
      'Account transfer',
      'Cash withdrawal',
      'Uncategorized',
    ],
  },
]

/**
 * Filter the master category list based on business type.
 * 'freelance' → C + C,E + none  (Schedule C lines)
 * 'property'  → E + C,E + none  (Schedule E lines: Rental income, Advertising, Auto & travel,
 *               Cleaning & maintenance, Commissions, Insurance, Legal & other professional fees,
 *               Management fees, Mortgage interest, Other interest, Repairs, Supplies, Taxes,
 *               Utilities, Depreciation & Section 179, Other expenses, Office expense,
 *               HOA & condo fees, Landscaping & grounds, Tenant-related expenses)
 * 'personal'  → PERSONAL_CATEGORIES (entirely separate list)
 */
function getGroupsForType(type: BusinessType): GroupDef[] {
  if (type === 'personal') return PERSONAL_CATEGORIES
  return ALL_CATEGORIES.filter((g) => {
    if (g.scheduleRef === 'none' || g.scheduleRef === 'C,E') return true
    if (type === 'freelance' && g.scheduleRef === 'C') return true
    if (type === 'property' && g.scheduleRef === 'E') return true
    return false
  })
}

export async function seedDefaultCategories(
  userId: string,
  db: SeedDb | PrismaClient,
  businessType: BusinessType
) {
  const groups = getGroupsForType(businessType)

  // Build all records up front
  const groupRows = groups.map((g, gi) => ({
    id: `default-${userId}-${g.group.toLowerCase().replace(/[\s/&'(),<>]+/g, '-').replace(/-+/g, '-').replace(/-$/, '')}`,
    userId,
    name: g.group,
    sortOrder: gi,
    scheduleRef: g.scheduleRef,
    taxType: g.taxType,
  }))

  const categoryRows = groups.flatMap((g, gi) => {
    const groupId = groupRows[gi].id
    return g.categories.map((catName, ci) => ({
      id: `default-${userId}-${groupId.replace(`default-${userId}-`, '')}-${catName.toLowerCase().replace(/[\s/&'(),<>]+/g, '-').replace(/-+/g, '-').replace(/-$/, '')}`,
      userId,
      name: catName,
      groupId,
      sortOrder: ci,
      statementRole: CATEGORY_STATEMENT_ROLES[catName] ?? null,
    }))
  })

  // Delete existing defaults for this user, then bulk insert — 3 queries total
  await db.categoryGroup.deleteMany({
    where: { userId, id: { startsWith: `default-${userId}-` } },
  })
  await db.categoryGroup.createMany({ data: groupRows })
  await db.category.createMany({ data: categoryRows })
}

/** Re-export the list for the onboarding UI to show counts */
export function getCategoryCounts() {
  const freelanceGroups = ALL_CATEGORIES.filter(
    (g) => g.scheduleRef === 'C' || g.scheduleRef === 'C,E' || g.scheduleRef === 'none'
  )
  const propertyGroups = ALL_CATEGORIES.filter(
    (g) => g.scheduleRef === 'E' || g.scheduleRef === 'C,E' || g.scheduleRef === 'none'
  )
  return {
    freelance: {
      groups: freelanceGroups.length,
      categories: freelanceGroups.reduce((s, g) => s + g.categories.length, 0),
    },
    property: {
      groups: propertyGroups.length,
      categories: propertyGroups.reduce((s, g) => s + g.categories.length, 0),
    },
    personal: {
      groups: PERSONAL_CATEGORIES.length,
      categories: PERSONAL_CATEGORIES.reduce((s, g) => s + g.categories.length, 0),
    },
  }
}
