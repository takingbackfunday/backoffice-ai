import { create } from 'zustand'
import type { PreviewRow, UploadState, UploadFile, ImportProfile, FilePreviewMeta } from '@/types'
import { addFiles as addFilesLogic } from '@/lib/session-files'
import { headerSignature } from '@/lib/import-signature'

interface AddFilesResponse {
  accepted: UploadFile[]
  rejected: { filename: string; reason: string }[]
}

interface UploadStore extends UploadState {
  addFiles: (files: UploadFile[]) => AddFilesResponse
  removeFile: (index: number) => void
  setProfileHit: (profile: ImportProfile | null) => void
  clearProfileHit: () => void
  setLastImport: (r: UploadState['lastImport']) => void
  setProfileStatus: (s: UploadState['profileStatus']) => void
  setStep: (step: UploadState['step']) => void
  setAccountId: (id: string) => void
  setPreviewRows: (rows: PreviewRow[], totalRows: number, duplicateCount: number, perFile?: FilePreviewMeta[]) => void
  reset: () => void
}

const initialState: UploadState = {
  step: 'upload',
  accountId: null,
  files: [],
  signature: null,
  profileHit: null,
  lastImport: null,
  profileStatus: 'idle',
  previewRows: [],
  totalRows: 0,
  duplicateCount: 0,
  perFile: [],
}

export const useUploadStore = create<UploadStore>((set, get) => ({
  ...initialState,

  addFiles: (incoming) => {
    const state = get()
    const result = addFilesLogic(state.files, state.signature, incoming)

    if (result.accepted.length === 0) return result

    const allFiles = [...state.files, ...result.accepted]
    const signature = state.signature ?? headerSignature(result.accepted[0].headers)

    set({
      files: allFiles,
      signature,
      step: 'map-columns',
      previewRows: [],
      totalRows: 0,
      duplicateCount: 0,
      perFile: [],
    })

    return result
  },

  removeFile: (index) => {
    const state = get()
    const files = state.files.filter((_, i) => i !== index)
    if (files.length === 0) {
      set({ ...initialState })
    } else {
      set({ files, previewRows: [], totalRows: 0, duplicateCount: 0, perFile: [] })
    }
  },

  // A remembered default must never replace an explicit destination or a
  // cleared selection ('') that requires the owner to choose again.
  setProfileHit: (profileHit) => set(state => ({
    profileHit, accountId: state.accountId ?? profileHit?.accountId ?? null,
  })),

  clearProfileHit: () => set({ profileHit: null }),

  setLastImport: (lastImport) => set({ lastImport }),

  setProfileStatus: (profileStatus) => set({ profileStatus }),

  setStep: (step) => set({ step }),

  setAccountId: (accountId) => set({ accountId }),

  setPreviewRows: (previewRows, totalRows, duplicateCount, perFile = []) =>
    set({ previewRows, totalRows, duplicateCount, perFile, step: 'preview' }),

  reset: () => set(initialState),
}))
