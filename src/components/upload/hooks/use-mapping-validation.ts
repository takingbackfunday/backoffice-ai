import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { analyzeCsv } from '@/lib/csv-structure'
import type { CsvMapping } from '@/lib/csv-processor'
import type { ImportProfile, UploadFile } from '@/types'
import type { MappingValidation } from '../col-select'
import { computeAiMappingChanges, type AiMappedField, type AiMappingChange } from '@/lib/ai-mapping-changes'
import { usePendingAiChanges } from '@/hooks/use-pending-ai-changes'
import { requestMappingValidation } from '@/lib/ai-mapping-validation-client'

export function useMappingValidation(args: {
  csvHeaders: string[]
  files: UploadFile[]
  source: UploadFile['source']
  profileHit: ImportProfile | null
  profileStatus: 'idle' | 'loading' | 'done'
  /** Effective AI column-help consent; null while preferences are loading. */
  aiHelpEnabled: boolean | null
  mapping: Partial<CsvMapping>
  setMapping: Dispatch<SetStateAction<Partial<CsvMapping>>>
  touchedRef: MutableRefObject<Set<string>>
}): {
  validation: MappingValidation | null
  validating: boolean
  aiPendingFields: ReadonlySet<string>
  aiChanges: AiMappingChange[]
  keepAiChanges: () => void
  undoAiChanges: () => void
  clearAiField: (field: string) => void
} {
  const { csvHeaders, files, source, profileHit, profileStatus, aiHelpEnabled, mapping, setMapping, touchedRef } = args
  const [validation, setValidation] = useState<MappingValidation | null>(null)
  const [validating, setValidating] = useState(false)
  const [aiChanges, setAiChanges] = useState<AiMappingChange[]>([])
  const mappingRef = useRef(mapping)
  const { pendingFields, markPending, confirm, undo, clearField } = usePendingAiChanges<Partial<CsvMapping>>()

  useEffect(() => { mappingRef.current = mapping }, [mapping])

  useEffect(() => {
    if (aiHelpEnabled !== true) return
    if (!csvHeaders.length || !files.length || profileHit || profileStatus !== 'done') return
    if (source === 'pdf') return
    const firstFile = files[0]
    if (!firstFile?.csvText) return
    const structure = analyzeCsv(firstFile.csvText)
    const first20 = structure.rows.slice(0, 20).map((fields) => {
      const obj: Record<string, string> = {}
      structure.headers.forEach((h, i) => {
        if (h && !(h in obj)) obj[h] = fields[i] ?? ''
      })
      return obj
    })

    const controller = new AbortController()
    let active = true
    setValidation(null)
    setValidating(true)

    requestMappingValidation(
      { headers: csvHeaders, sampleRows: first20, mapping },
      { signal: controller.signal },
    )
      .then((result) => {
        if (!active || controller.signal.aborted) return
        if (result.skipped || !result.data) return
        const data = result.data as MappingValidation
        setValidation(data)
        const changes = computeAiMappingChanges(mappingRef.current, data, touchedRef.current, csvHeaders)
        if (changes.length > 0) {
          for (const change of changes) markPending(change.field, mappingRef.current)
          setAiChanges(changes)
          setMapping((m) => {
            const next = { ...m }
            for (const change of changes) {
              if (!touchedRef.current.has(change.field)) next[change.field] = change.to
            }
            return next
          })
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active && !controller.signal.aborted) setValidating(false)
      })

    return () => {
      active = false
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [csvHeaders.join(','), files[0]?.csvText, profileHit, profileStatus, aiHelpEnabled])

  // Turning AI column help OFF stops requests and reverts only still-unconfirmed
  // AI mapping changes; manual edits and already-kept changes stay put.
  useEffect(() => {
    if (aiHelpEnabled !== false) return
    setValidation(null)
    setValidating(false)
    setAiChanges([])
    const fields = [...pendingFields]
    if (fields.length === 0) return
    undo((snapshot) => setMapping((m) => {
      const next = { ...m }
      for (const field of fields) next[field as AiMappedField] = snapshot[field as AiMappedField]
      return next
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiHelpEnabled])

  return {
    validation,
    validating,
    aiPendingFields: pendingFields,
    aiChanges: aiChanges.filter((change) => pendingFields.has(change.field)),
    keepAiChanges: () => { confirm(); setAiChanges([]) },
    undoAiChanges: () => {
      const fields = [...pendingFields]
      undo((snapshot) => setMapping((m) => {
        const next = { ...m }
        for (const field of fields) next[field as AiMappedField] = snapshot[field as AiMappedField]
        return next
      }))
      setAiChanges([])
    },
    clearAiField: (field) => clearField(field),
  }
}
