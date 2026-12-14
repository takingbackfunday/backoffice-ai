'use client'

import { createContext, useContext } from 'react'

const AssignmentContext = createContext('Assigned to')
export const AssignmentLabelProvider = AssignmentContext.Provider

export function useAssignmentLabel() {
  return useContext(AssignmentContext)
}
