'use client'

import { createContext, useContext } from 'react'
import type { BusinessType } from '@/lib/business-type'

const AssignmentContext = createContext('Assigned to')
const TypeContext = createContext<BusinessType | null>(null)
export const useAssignmentType = () => useContext(TypeContext)
export function AssignmentLabelProvider({ children, value, businessType = null }: {
  children: React.ReactNode; value: string; businessType?: BusinessType | null
}) {
  return <TypeContext.Provider value={businessType}><AssignmentContext.Provider value={value}>{children}</AssignmentContext.Provider></TypeContext.Provider>
}

export function useAssignmentLabel() {
  return useContext(AssignmentContext)
}
