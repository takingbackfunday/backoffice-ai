'use client'

export function AiColumnHelpToggle({
  enabled,
  loaded,
  saving,
  error,
  onToggle,
}: {
  enabled: boolean
  loaded: boolean
  saving: boolean
  error: string | null
  onToggle: (next: boolean) => void
}) {
  const disabled = !loaded || saving
  return (
    <div className="rounded-md border p-3 space-y-2" data-testid="ai-column-help">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">AI column help</p>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="AI column help"
          disabled={disabled}
          onClick={() => onToggle(!enabled)}
          data-testid="ai-column-help-toggle"
          className={`inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 text-sm font-medium disabled:opacity-50 ${
            enabled ? 'border-primary/50 bg-primary/10' : 'bg-muted/30'
          }`}
        >
          <span
            aria-hidden="true"
            className={`size-2 rounded-full ${enabled ? 'bg-primary' : 'bg-muted-foreground/50'}`}
          />
          {saving ? 'Saving…' : enabled ? 'On' : 'Off'}
        </button>
      </div>
      <p className="text-xs text-muted-foreground leading-relaxed">
        Off until you turn it on. Sends column headers + up to 20 sample rows to OpenRouter to suggest column mappings.
        Manual mapping always works without it.
      </p>
      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
    </div>
  )
}
