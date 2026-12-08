'use client'

import { useEffect, useRef, useState } from 'react'

interface Category {
  id: string
  name: string
  groupId: string
  sortOrder: number
  is1099Trackable?: boolean
  _count: { transactions: number }
}

interface CategoryGroupWithCounts {
  id: string
  name: string
  sortOrder: number
  taxType?: string | null
  categories: Category[]
}

export function CategoryManager({ initialGroups, enableTaxType = false }: { initialGroups?: CategoryGroupWithCounts[]; enableTaxType?: boolean } = {}) {
  const [groups, setGroups] = useState<CategoryGroupWithCounts[]>(initialGroups ?? [])
  const [loading, setLoading] = useState(!initialGroups)
  const [error, setError] = useState<string | null>(null)

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set(initialGroups?.map(g => g.id) ?? []))

  // Add group
  const [newGroupName, setNewGroupName] = useState('')
  const [addingGroup, setAddingGroup] = useState(false)

  // Add category
  const [addingCatGroupId, setAddingCatGroupId] = useState<string | null>(null)
  const [newCatName, setNewCatName] = useState('')

  // Rename
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameType, setRenameType] = useState<'group' | 'category' | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const renameRef = useRef<HTMLInputElement>(null)

  // Delete
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const savingRef = useRef(false)

  useEffect(() => {
    if (initialGroups) return
    fetch('/api/category-groups')
      .then((r) => r.json())
      .then((j) => { if (!j.error) { setGroups(j.data ?? []); setCollapsed(new Set((j.data ?? []).map((g: { id: string }) => g.id))) } })
      .catch(() => setError('Failed to load categories'))
      .finally(() => setLoading(false))
  }, [initialGroups])

  useEffect(() => {
    if (renamingId) renameRef.current?.focus()
  }, [renamingId])

  function toggleCollapse(id: string) {
    setCollapsed((s) => {
      const n = new Set(s)
      n.has(id) ? n.delete(id) : n.add(id)
      return n
    })
  }

  async function addGroup() {
    const name = newGroupName.trim()
    if (!name) return
    setAddingGroup(true)
    try {
      const res = await fetch('/api/category-groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      const j = await res.json()
      if (!res.ok || j.error) { setError(j.error ?? 'Failed to add group'); return }
      setGroups((prev) => [...prev, { ...j.data, categories: [] }])
      setNewGroupName('')
    } finally {
      setAddingGroup(false)
    }
  }

  async function addCategory(groupId: string) {
    const name = newCatName.trim()
    if (!name) return
    try {
      const res = await fetch('/api/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, groupId }),
      })
      const j = await res.json()
      if (!res.ok || j.error) { setError(j.error ?? 'Failed to add category'); return }
      setGroups((prev) => prev.map((g) =>
        g.id === groupId
          ? { ...g, categories: [...g.categories, { ...j.data, _count: { transactions: 0 } }] }
          : g
      ))
      setNewCatName('')
      setAddingCatGroupId(null)
    } catch {
      setError('Failed to add category')
    }
  }

  async function patchTaxonomy(path: string, data: Record<string, unknown>) {
    if (savingRef.current) return false
    savingRef.current = true
    setError(null)
    try {
      const send = async (body: Record<string, unknown>) => {
        const response = await fetch(path, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        return { response, result: await response.json() }
      }
      let { response, result } = await send(data)
      if (response.status === 409 && result.meta?.code === 'CONFIRM_LOCKED_IMPACT') {
        if (!window.confirm(`${result.error}\n\nApply the change?`)) return false
        ;({ response, result } = await send({ ...data, expectedLockedRowCount: result.meta.lockedRowCount }))
      }
      if (!response.ok || result.error) throw new Error(result.error ?? 'Could not update the category.')
      return true
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not update the category.')
      return false
    } finally { savingRef.current = false }
  }

  async function renameGroup(id: string) {
    const name = renameValue.trim()
    if (!name) { setRenamingId(null); return }
    if (await patchTaxonomy(`/api/category-groups/${id}`, { name })) {
      setGroups((prev) => prev.map((g) => g.id === id ? { ...g, name } : g))
    }
    setRenamingId(null)
  }

  async function renameCategory(id: string) {
    const name = renameValue.trim()
    if (!name) { setRenamingId(null); return }
    if (await patchTaxonomy(`/api/categories/${id}`, { name })) {
      setGroups((prev) => prev.map((g) => ({
        ...g,
        categories: g.categories.map((c) => c.id === id ? { ...c, name } : c),
      })))
    }
    setRenamingId(null)
  }

  async function toggle1099Category(id: string, checked: boolean) {
    if (await patchTaxonomy(`/api/categories/${id}`, { is1099Trackable: checked })) {
      setGroups((prev) => prev.map((g) => ({
        ...g,
        categories: g.categories.map((c) => c.id === id ? { ...c, is1099Trackable: checked } : c),
      })))
    }
  }

  async function deleteGroup(id: string) {
    setDeletingId(id)
    const res = await fetch(`/api/category-groups/${id}`, { method: 'DELETE' })
    const j = await res.json()
    if (!res.ok || j.error) { setError(j.error ?? 'Failed to delete group'); setDeletingId(null); return }
    setGroups((prev) => prev.filter((g) => g.id !== id))
    setDeletingId(null)
  }

  async function deleteCategory(id: string) {
    setDeletingId(id)
    const res = await fetch(`/api/categories/${id}`, { method: 'DELETE' })
    const j = await res.json()
    if (!res.ok || j.error) { setError(j.error ?? 'Failed to delete category'); setDeletingId(null); return }
    setGroups((prev) => prev.map((g) => ({ ...g, categories: g.categories.filter((c) => c.id !== id) })))
    setDeletingId(null)
  }

  if (loading) return <p className="text-sm text-muted-foreground">Loading…</p>

  return (
    <div className="w-full max-w-md space-y-px" data-testid="category-manager">
      {error && <p className="text-xs text-red-600 mb-1" role="alert">{error}</p>}

      {groups.map((group) => (
        <div key={group.id} className="rounded border overflow-hidden">
          {/* Group header */}
          <div className="flex items-center gap-1.5 bg-muted/60 px-2 py-0.5">
            <button
              onClick={() => toggleCollapse(group.id)}
              className="text-muted-foreground hover:text-foreground text-[10px] leading-none w-3"
              aria-label={collapsed.has(group.id) ? 'Expand group' : 'Collapse group'}
            >
              {collapsed.has(group.id) ? '▶' : '▼'}
            </button>

            {renamingId === group.id && renameType === 'group' ? (
              <input
                ref={renameRef}
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') renameGroup(group.id)
                  if (e.key === 'Escape') setRenamingId(null)
                }}
                onBlur={() => renameGroup(group.id)}
                className="flex-1 rounded border border-blue-400 px-1.5 py-px text-sm font-semibold outline-none"
                aria-label="Rename group"
              />
            ) : (
              <span
                className="flex-1 text-sm font-semibold cursor-pointer hover:text-primary"
                onClick={() => { setRenamingId(group.id); setRenameType('group'); setRenameValue(group.name) }}
                title="Click to rename"
              >
                {group.name}
              </span>
            )}

          <span className="text-[10px] text-muted-foreground">{group.categories.length}</span>
            {enableTaxType && <select className="rounded border bg-background p-1 text-xs" aria-label={`Tax treatment for ${group.name}`}
              value={group.taxType ?? ''} onChange={async event => {
                const taxType = event.target.value || null
                if (await patchTaxonomy(`/api/category-groups/${group.id}`, { taxType })) {
                  setGroups(items => items.map(item => item.id === group.id ? { ...item, taxType } : item))
                }
              }}>
              <option value="">Untyped</option><option value="income">Income</option><option value="expense">Expense</option><option value="non_deductible">Non-deductible</option>
            </select>}

            <button
              onClick={() => deleteGroup(group.id)}
              disabled={deletingId === group.id || group.categories.some((c) => c._count.transactions > 0)}
              className="text-muted-foreground hover:text-red-600 disabled:opacity-30 text-[11px] leading-none px-0.5"
              title={group.categories.some((c) => c._count.transactions > 0)
                ? 'Cannot delete: categories have transactions'
                : 'Delete group'}
              aria-label="Delete group"
            >
              🗑
            </button>
          </div>

          {/* Categories */}
          {!collapsed.has(group.id) && (
            <ul className="divide-y divide-border/50">
              {group.categories.map((cat) => (
                <li key={cat.id} className="flex items-center gap-1.5 px-6 py-px hover:bg-muted/20">
                  {renamingId === cat.id && renameType === 'category' ? (
                    <input
                      ref={renameRef}
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') renameCategory(cat.id)
                        if (e.key === 'Escape') setRenamingId(null)
                      }}
                      onBlur={() => renameCategory(cat.id)}
                      className="flex-1 rounded border border-blue-400 px-1.5 py-px text-xs outline-none"
                      aria-label="Rename category"
                    />
                  ) : (
                    <span
                      className="flex-1 text-xs cursor-pointer hover:text-primary"
                      onClick={() => { setRenamingId(cat.id); setRenameType('category'); setRenameValue(cat.name) }}
                      title="Click to rename"
                    >
                      {cat.name}
                    </span>
                  )}

                  <span className="text-[10px] text-muted-foreground tabular-nums">
                    {cat._count.transactions}
                  </span>

                  <label className="flex items-center gap-0.5 text-[10px] text-muted-foreground" title="Owner-tagged 1099 candidate category">
                    <input
                      type="checkbox"
                      checked={!!cat.is1099Trackable}
                      onChange={(e) => toggle1099Category(cat.id, e.target.checked)}
                      aria-label={`1099 candidate ${cat.name}`}
                    />
                    1099
                  </label>

                  <button
                    onClick={() => deleteCategory(cat.id)}
                    disabled={deletingId === cat.id || cat._count.transactions > 0}
                    className="text-muted-foreground hover:text-red-600 disabled:opacity-30 text-[11px] leading-none px-0.5"
                    title={cat._count.transactions > 0 ? 'Cannot delete: has transactions' : 'Delete category'}
                    aria-label="Delete category"
                  >
                    🗑
                  </button>
                </li>
              ))}

              {/* Add category inline */}
              {addingCatGroupId === group.id ? (
                <li className="flex items-center gap-1.5 px-6 py-0.5">
                  <input
                    autoFocus
                    value={newCatName}
                    onChange={(e) => setNewCatName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') addCategory(group.id)
                      if (e.key === 'Escape') { setAddingCatGroupId(null); setNewCatName('') }
                    }}
                    placeholder="Category name…"
                    className="flex-1 rounded border px-1.5 py-px text-xs"
                    aria-label="New category name"
                  />
                  <button
                    onClick={() => addCategory(group.id)}
                    className="rounded bg-primary px-2 py-px text-xs text-primary-foreground"
                  >
                    Add
                  </button>
                  <button
                    onClick={() => { setAddingCatGroupId(null); setNewCatName('') }}
                    className="rounded border px-2 py-px text-xs"
                  >
                    Cancel
                  </button>
                </li>
              ) : (
                <li className="px-6 py-px">
                  <button
                    onClick={() => { setAddingCatGroupId(group.id); setNewCatName('') }}
                    className="text-xs text-primary hover:underline"
                  >
                    + Add category
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      ))}

      {/* Add group */}
      <div className="flex items-center gap-1.5 pt-1">
        <input
          value={newGroupName}
          onChange={(e) => setNewGroupName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') addGroup() }}
          placeholder="New group name…"
          className="rounded border px-2 py-0.5 text-xs w-44"
          aria-label="New group name"
        />
        <button
          onClick={addGroup}
          disabled={addingGroup || !newGroupName.trim()}
          className="rounded bg-primary px-3 py-0.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
        >
          {addingGroup ? 'Adding…' : 'Add group'}
        </button>
      </div>
    </div>
  )
}
