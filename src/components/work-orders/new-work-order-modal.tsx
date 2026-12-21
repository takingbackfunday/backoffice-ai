'use client'

import { useState, useEffect } from 'react'
import { X, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

interface Project { id: string; name: string; type: string; slug: string }
interface Job { id: string; name: string; status: string }
interface MaintenanceRequest { id: string; title: string; status: string }
interface Unit { id: string; unitLabel: string }
interface Vendor { id: string; name: string; specialty: string | null }

interface Props {
  onClose: () => void
  onCreated?: () => void
  defaultType?: 'CLIENT' | 'PROPERTY'
}

export function NewWorkOrderModal({ onClose, onCreated, defaultType }: Props) {
  const [step, setStep] = useState<1 | 2 | 3>(1)

  const [projects, setProjects] = useState<Project[]>([])
  const [loadingProjects, setLoadingProjects] = useState(true)
  const [selectedProject, setSelectedProject] = useState<Project | null>(null)
  const [selectedProjectId, setSelectedProjectId] = useState('')

  const [creatingProject, setCreatingProject] = useState(false)
  const [newProjectName, setNewProjectName] = useState('')
  const [newProjectType, setNewProjectType] = useState<'CLIENT' | 'PROPERTY'>(defaultType ?? 'CLIENT')
  const [newProjectAddress, setNewProjectAddress] = useState('')
  const [savingProject, setSavingProject] = useState(false)

  const [jobs, setJobs] = useState<Job[]>([])
  const [maintenanceRequests, setMaintenanceRequests] = useState<MaintenanceRequest[]>([])
  const [units, setUnits] = useState<Unit[]>([])
  const [loadingContext, setLoadingContext] = useState(false)
  const [selectedJobId, setSelectedJobId] = useState('')
  const [selectedMaintenanceId, setSelectedMaintenanceId] = useState('')

  const [creatingJob, setCreatingJob] = useState(false)
  const [newJobName, setNewJobName] = useState('')
  const [savingJob, setSavingJob] = useState(false)

  const [creatingMaintenance, setCreatingMaintenance] = useState(false)
  const [newMaintenance, setNewMaintenance] = useState({ unitId: '', title: '', description: '' })
  const [savingMaintenance, setSavingMaintenance] = useState(false)

  const [vendors, setVendors] = useState<Vendor[]>([])
  const [form, setForm] = useState({ title: '', description: '', vendorId: '', agreedCost: '', scheduledDate: '' })
  const [creatingVendor, setCreatingVendor] = useState(false)
  const [newVendorName, setNewVendorName] = useState('')
  const [newVendorSpecialty, setNewVendorSpecialty] = useState('')
  const [savingVendor, setSavingVendor] = useState(false)

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const url = defaultType ? `/api/projects?type=${defaultType}` : '/api/projects'
    fetch(url)
      .then(r => r.json())
      .then(j => setProjects(j.data ?? []))
      .finally(() => setLoadingProjects(false))
  }, [defaultType])

  async function createProject() {
    const type = defaultType ?? newProjectType
    if (!newProjectName.trim()) return
    if (type === 'PROPERTY' && !newProjectAddress.trim()) return
    setSavingProject(true)
    try {
      const body: Record<string, unknown> = { name: newProjectName.trim(), type }
      if (type === 'PROPERTY') body.property = { address: newProjectAddress.trim() }
      const r = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (r.ok) {
        const j = await r.json()
        const project = j.data as Project
        setProjects(prev => [...prev, project])
        setCreatingProject(false)
        setNewProjectName('')
        setNewProjectAddress('')
        setSelectedProjectId(project.id)
        selectProject(project)
      }
    } finally {
      setSavingProject(false)
    }
  }

  async function selectProject(project: Project) {
    setSelectedProject(project)
    setSelectedProjectId(project.id)
    setLoadingContext(true)
    try {
      if (project.type === 'CLIENT') {
        const r = await fetch(`/api/projects/${project.id}/jobs`)
        const j = await r.json()
        setJobs(j.data ?? [])
      } else if (project.type === 'PROPERTY') {
        const [mrRes, unitsRes] = await Promise.all([
          fetch(`/api/projects/${project.id}/maintenance`),
          fetch(`/api/projects/${project.id}/units`),
        ])
        const mrJson = await mrRes.json()
        const unitsJson = await unitsRes.json()
        setMaintenanceRequests(mrJson.data ?? [])
        setUnits(unitsJson.data ?? [])
      }
    } finally {
      setLoadingContext(false)
    }
    setStep(2)
  }

  async function createJob() {
    if (!newJobName.trim() || !selectedProject) return
    setSavingJob(true)
    try {
      const r = await fetch(`/api/projects/${selectedProject.id}/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newJobName.trim() }),
      })
      if (r.ok) {
        const j = await r.json()
        const job = j.data as Job
        setJobs(prev => [...prev, job])
        setSelectedJobId(job.id)
        setCreatingJob(false)
        setNewJobName('')
        goToStep3()
      }
    } finally {
      setSavingJob(false)
    }
  }

  async function goToStep3() {
    const r = await fetch('/api/vendors')
    const j = await r.json()
    setVendors(j.data ?? [])
    setStep(3)
  }

  async function createVendor() {
    if (!newVendorName.trim()) return
    setSavingVendor(true)
    try {
      const r = await fetch('/api/vendors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newVendorName.trim(), specialty: newVendorSpecialty || undefined }),
      })
      if (r.ok) {
        const j = await r.json()
        setVendors(prev => [...prev, j.data])
        setForm(p => ({ ...p, vendorId: j.data.id }))
        setCreatingVendor(false)
        setNewVendorName('')
        setNewVendorSpecialty('')
      }
    } finally {
      setSavingVendor(false)
    }
  }

  async function createMaintenanceRequest() {
    if (!selectedProject || !newMaintenance.unitId || !newMaintenance.title.trim()) return
    setSavingMaintenance(true)
    try {
      const r = await fetch(`/api/projects/${selectedProject.id}/maintenance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unitId: newMaintenance.unitId,
          title: newMaintenance.title.trim(),
          description: newMaintenance.description.trim() || 'Work order initiated',
        }),
      })
      if (r.ok) {
        const j = await r.json()
        const req = j.data as MaintenanceRequest
        setMaintenanceRequests(prev => [...prev, req])
        setSelectedMaintenanceId(req.id)
        setCreatingMaintenance(false)
        setNewMaintenance({ unitId: '', title: '', description: '' })
        goToStep3()
      } else {
        const j = await r.json()
        setError(j.error ?? 'Failed to create maintenance request')
      }
    } finally {
      setSavingMaintenance(false)
    }
  }

  async function submit() {
    if (!selectedProject || !form.title.trim()) return
    setSaving(true)
    setError(null)
    try {
      const r = await fetch(`/api/projects/${selectedProject.id}/work-orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: form.title,
          description: form.description || undefined,
          vendorId: form.vendorId || undefined,
          agreedCost: form.agreedCost ? Number(form.agreedCost) : undefined,
          scheduledDate: form.scheduledDate || undefined,
          ...(selectedProject.type === 'CLIENT' && selectedJobId ? { jobId: selectedJobId } : {}),
          ...(selectedProject.type === 'PROPERTY' && selectedMaintenanceId ? { maintenanceRequestId: selectedMaintenanceId } : {}),
        }),
      })
      if (r.ok) {
        onCreated?.()
        onClose()
      } else {
        const j = await r.json()
        setError(j.error ?? 'Failed to create work order')
      }
    } finally {
      setSaving(false)
    }
  }

  const stepLabels = selectedProject?.type === 'CLIENT'
    ? ['Project', 'Job', 'Details']
    : ['Property', 'Request', 'Details']

  const needsAddress = (defaultType === 'PROPERTY') || (!defaultType && newProjectType === 'PROPERTY')

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-background rounded-lg border shadow-lg w-full max-w-md">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <div>
            <h2 className="text-sm font-semibold">New sub-contract work order</h2>
            <div className="flex items-center gap-1 mt-1">
              {[1, 2, 3].map(n => (
                <span key={n} className={cn('text-xs', n === step ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                  {stepLabels[n - 1] ?? n}{n < 3 && <ChevronRight className="inline w-3 h-3 mx-0.5" />}
                </span>
              ))}
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Step 1: Pick project */}
          {step === 1 && (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">
                {defaultType === 'CLIENT' ? 'Which client project is this for?' : defaultType === 'PROPERTY' ? 'Which property is this for?' : 'Which project is this for?'}
              </p>
              {loadingProjects ? (
                <p className="text-xs text-muted-foreground">Loading…</p>
              ) : creatingProject ? (
                <div className="space-y-2">
                  <input
                    autoFocus
                    value={newProjectName}
                    onChange={e => setNewProjectName(e.target.value)}
                    placeholder={defaultType === 'PROPERTY' ? 'Property name *' : 'Project name *'}
                    className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                  />
                  {!defaultType && (
                    <select
                      value={newProjectType}
                      onChange={e => setNewProjectType(e.target.value as 'CLIENT' | 'PROPERTY')}
                      className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                    >
                      <option value="CLIENT">Client project</option>
                      <option value="PROPERTY">Property</option>
                    </select>
                  )}
                  {needsAddress && (
                    <input
                      value={newProjectAddress}
                      onChange={e => setNewProjectAddress(e.target.value)}
                      placeholder="Property address *"
                      className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                    />
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={createProject}
                      disabled={savingProject || !newProjectName.trim() || (needsAddress && !newProjectAddress.trim())}
                      className="rounded bg-primary px-2 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
                    >
                      {savingProject ? 'Creating…' : 'Create'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setCreatingProject(false); setNewProjectName(''); setNewProjectAddress('') }}
                      className="text-xs text-muted-foreground hover:text-foreground"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <select
                  value={selectedProjectId}
                  onChange={e => {
                    if (e.target.value === '__new__') { setCreatingProject(true); return }
                    if (e.target.value) {
                      const project = projects.find(w => w.id === e.target.value)
                      if (project) selectProject(project)
                    }
                  }}
                  className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                >
                  <option value="" disabled>Select a project…</option>
                  {projects.map(project => (
                    <option key={project.id} value={project.id}>
                      {project.name}{!defaultType ? ` (${project.type === 'CLIENT' ? 'Client' : 'Property'})` : ''}
                    </option>
                  ))}
                  <option value="__new__">
                    {defaultType === 'CLIENT' ? '+ New client project…' : defaultType === 'PROPERTY' ? '+ New property…' : '+ New project…'}
                  </option>
                </select>
              )}
            </div>
          )}

          {/* Step 2: Pick context (job or maintenance request) */}
          {step === 2 && selectedProject && (
            <div className="space-y-3">
              {loadingContext ? (
                <p className="text-xs text-muted-foreground">Loading…</p>
              ) : selectedProject.type === 'CLIENT' ? (
                <>
                  <p className="text-xs text-muted-foreground">Which job is this for? (optional)</p>
                  {creatingJob ? (
                    <div className="space-y-2">
                      <input
                        autoFocus
                        value={newJobName}
                        onChange={e => setNewJobName(e.target.value)}
                        placeholder="Job name *"
                        className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={createJob}
                          disabled={savingJob || !newJobName.trim()}
                          className="rounded bg-primary px-2 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
                        >
                          {savingJob ? 'Creating…' : 'Create'}
                        </button>
                        <button
                          type="button"
                          onClick={() => { setCreatingJob(false); setNewJobName('') }}
                          className="text-xs text-muted-foreground hover:text-foreground"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <select
                      defaultValue=""
                      onChange={e => {
                        if (e.target.value === '__new__') { setCreatingJob(true); return }
                        if (e.target.value === '__none__') { setSelectedJobId(''); goToStep3(); return }
                        if (e.target.value) { setSelectedJobId(e.target.value); goToStep3() }
                      }}
                      className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                    >
                      <option value="" disabled>Select a job…</option>
                      <option value="__none__">— No specific job —</option>
                      {jobs.map(job => (
                        <option key={job.id} value={job.id}>{job.name} ({job.status})</option>
                      ))}
                      <option value="__new__">+ New job…</option>
                    </select>
                  )}
                </>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">Which maintenance request is this for? (optional)</p>
                  {creatingMaintenance ? (
                    <div className="space-y-2">
                      <select
                        value={newMaintenance.unitId}
                        onChange={e => setNewMaintenance(p => ({ ...p, unitId: e.target.value }))}
                        className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                      >
                        <option value="" disabled>Select a unit…</option>
                        {units.map(u => (
                          <option key={u.id} value={u.id}>{u.unitLabel}</option>
                        ))}
                      </select>
                      <input
                        autoFocus
                        value={newMaintenance.title}
                        onChange={e => setNewMaintenance(p => ({ ...p, title: e.target.value }))}
                        placeholder="Request title *"
                        className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                      />
                      <textarea
                        value={newMaintenance.description}
                        onChange={e => setNewMaintenance(p => ({ ...p, description: e.target.value }))}
                        placeholder="Description (optional)"
                        rows={2}
                        className="w-full rounded border px-2 py-1.5 text-sm bg-background resize-none"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={createMaintenanceRequest}
                          disabled={savingMaintenance || !newMaintenance.unitId || !newMaintenance.title.trim()}
                          className="rounded bg-primary px-2 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
                        >
                          {savingMaintenance ? 'Creating…' : 'Create'}
                        </button>
                        <button
                          type="button"
                          onClick={() => { setCreatingMaintenance(false); setNewMaintenance({ unitId: '', title: '', description: '' }) }}
                          className="text-xs text-muted-foreground hover:text-foreground"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <select
                      defaultValue=""
                      onChange={e => {
                        if (e.target.value === '__new__') { setCreatingMaintenance(true); return }
                        if (e.target.value === '__none__') { setSelectedMaintenanceId(''); goToStep3(); return }
                        if (e.target.value) { setSelectedMaintenanceId(e.target.value); goToStep3() }
                      }}
                      className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                    >
                      <option value="" disabled>Select a request…</option>
                      <option value="__none__">— No specific request —</option>
                      {maintenanceRequests.map(mr => (
                        <option key={mr.id} value={mr.id}>{mr.title} ({mr.status})</option>
                      ))}
                      <option value="__new__">+ New maintenance request…</option>
                    </select>
                  )}
                </>
              )}
              {!creatingJob && (
                <button type="button" onClick={() => setStep(1)} className="text-xs text-muted-foreground hover:text-foreground">← Back</button>
              )}
            </div>
          )}

          {/* Step 3: Work order details */}
          {step === 3 && (
            <div className="space-y-3">
              <div>
                <label className="text-xs text-muted-foreground">Title *</label>
                <input
                  autoFocus
                  value={form.title}
                  onChange={e => setForm(p => ({ ...p, title: e.target.value }))}
                  placeholder="Plumbing repair, Sound mixing…"
                  className="mt-0.5 w-full rounded border px-2 py-1.5 text-sm bg-background"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-muted-foreground">Vendor</label>
                  {creatingVendor ? (
                    <div className="mt-0.5 space-y-1">
                      <input
                        autoFocus
                        value={newVendorName}
                        onChange={e => setNewVendorName(e.target.value)}
                        placeholder="Vendor name *"
                        className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                      />
                      <input
                        value={newVendorSpecialty}
                        onChange={e => setNewVendorSpecialty(e.target.value)}
                        placeholder="Specialty (optional)"
                        className="w-full rounded border px-2 py-1.5 text-sm bg-background"
                      />
                      <div className="flex gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={createVendor}
                          disabled={savingVendor || !newVendorName.trim()}
                          className="rounded bg-primary px-2 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
                        >
                          {savingVendor ? 'Creating…' : 'Create'}
                        </button>
                        <button type="button" onClick={() => { setCreatingVendor(false); setNewVendorName(''); setNewVendorSpecialty('') }} className="text-xs text-muted-foreground hover:text-foreground">Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <select
                      value={form.vendorId}
                      onChange={e => {
                        if (e.target.value === '__new__') { setCreatingVendor(true); setForm(p => ({ ...p, vendorId: '' })) }
                        else { setForm(p => ({ ...p, vendorId: e.target.value })) }
                      }}
                      className="mt-0.5 w-full rounded border px-2 py-1.5 text-sm bg-background"
                    >
                      <option value="">— Unassigned —</option>
                      {vendors.map(v => (
                        <option key={v.id} value={v.id}>{v.name}{v.specialty ? ` (${v.specialty})` : ''}</option>
                      ))}
                      <option value="__new__">+ New vendor…</option>
                    </select>
                  )}
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">Agreed cost</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.agreedCost}
                    onChange={e => setForm(p => ({ ...p, agreedCost: e.target.value }))}
                    placeholder="0.00"
                    className="mt-0.5 w-full rounded border px-2 py-1.5 text-sm bg-background"
                  />
                </div>
                <div className="col-span-2">
                  <label className="text-xs text-muted-foreground">Scheduled date</label>
                  <input
                    type="date"
                    value={form.scheduledDate}
                    onChange={e => setForm(p => ({ ...p, scheduledDate: e.target.value }))}
                    className="mt-0.5 w-full rounded border px-2 py-1.5 text-sm bg-background"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs text-muted-foreground">Description</label>
                <textarea
                  value={form.description}
                  onChange={e => setForm(p => ({ ...p, description: e.target.value }))}
                  rows={2}
                  className="mt-0.5 w-full rounded border px-2 py-1.5 text-sm bg-background resize-none"
                />
              </div>

              {error && <p className="text-xs text-red-600">{error}</p>}

              <div className="flex items-center justify-between pt-1">
                <button type="button" onClick={() => setStep(2)} className="text-xs text-muted-foreground hover:text-foreground">← Back</button>
                <button
                  type="button"
                  onClick={submit}
                  disabled={saving || !form.title.trim()}
                  className="rounded-md bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {saving ? 'Creating…' : 'Create work order'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
