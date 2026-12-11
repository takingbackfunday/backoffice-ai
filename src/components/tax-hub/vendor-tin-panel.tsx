'use client'

import { Fragment, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { VendorTaxFields } from '@/components/vendors/vendor-tax-fields'
import type { TaxHubVendor } from '@/lib/tax-hub/load'

export function VendorTinPanel({ vendors }: { vendors: TaxHubVendor[] }) {
  const router = useRouter()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [taxClassification, setTaxClassification] = useState('UNKNOWN')
  const [tin, setTin] = useState('')
  const [isAttorney, setIsAttorney] = useState(false)
  const [is1099Trackable, setIs1099Trackable] = useState(true)
  const [mailingAddress, setMailingAddress] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function startEdit(vendor: TaxHubVendor) {
    setEditingId(vendor.id)
    setTaxClassification(vendor.taxClassification)
    setTin('')
    setIsAttorney(vendor.isAttorney)
    setIs1099Trackable(vendor.is1099Trackable)
    setMailingAddress(vendor.mailingAddress ?? '')
    setError(null)
  }

  async function save(vendorId: string) {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(`/api/vendors/${vendorId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mailingAddress,
          taxClassification,
          isAttorney,
          is1099Trackable,
          ...(tin.trim() ? { tin: tin.trim() } : {}),
        }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok || json?.error) {
        setError(json?.error ?? 'Could not save the vendor tax profile.')
        return
      }
      setEditingId(null)
      router.refresh()
    } catch {
      setError('Could not save the vendor tax profile.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section id="vendor-tins" aria-label="Vendor TINs and tax profiles" className="rounded-lg border bg-card p-4">
      <details open>
        <summary className="cursor-pointer text-base font-semibold">
          Vendor TINs &amp; 1099 tax profiles (app-only)
        </summary>
        <p className="mt-2 text-sm text-muted-foreground">
          TINs are encrypted at rest and never exposed to MCP. Edit here when preparing 1099s.
        </p>
        {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
        {vendors.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No vendors yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/30 text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Vendor</th>
                  <th className="px-3 py-2 font-medium">Tax classification</th>
                  <th className="px-3 py-2 font-medium">TIN</th>
                  <th className="px-3 py-2 font-medium">1099-trackable</th>
                  <th className="px-3 py-2 font-medium">W-9 on file</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {vendors.map((vendor) => (
                  <Fragment key={vendor.id}>
                    <tr className="border-b last:border-0">
                      <td className="px-3 py-2">
                        <Link className="font-medium underline" href={`/vendors/${vendor.id}`}>{vendor.name}</Link>
                      </td>
                      <td className="px-3 py-2">{vendor.taxClassification}</td>
                      <td className="px-3 py-2">{vendor.tinStatus === 'PRESENT' ? `••••${vendor.tinLast4 ?? ''}` : 'Missing'}</td>
                      <td className="px-3 py-2">{vendor.is1099Trackable ? 'Yes' : 'No'}</td>
                      <td className="px-3 py-2">{vendor.hasW9 ? 'Yes' : 'No'}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          className="rounded border px-2 py-1 text-xs hover:bg-muted/40"
                          onClick={() => (editingId === vendor.id ? setEditingId(null) : startEdit(vendor))}
                        >
                          {editingId === vendor.id ? 'Cancel' : 'Edit'}
                        </button>
                      </td>
                    </tr>
                    {editingId === vendor.id && (
                      <tr key={`${vendor.id}-edit`} className="border-b bg-muted/20 last:border-0">
                        <td className="px-3 py-3" colSpan={6}>
                          <div className="space-y-3">
                            <div>
                              <label className="text-xs text-muted-foreground" htmlFor={`mailing-${vendor.id}`}>Mailing address</label>
                              <input
                                id={`mailing-${vendor.id}`}
                                value={mailingAddress}
                                onChange={(e) => setMailingAddress(e.target.value)}
                                className="mt-0.5 w-full rounded border px-2 py-1.5 text-sm bg-background"
                                autoComplete="off"
                              />
                            </div>
                            <VendorTaxFields
                              taxClassification={taxClassification}
                              onTaxClassificationChange={setTaxClassification}
                              tin={tin}
                              onTinChange={setTin}
                              tinLast4={vendor.tinLast4}
                              isAttorney={isAttorney}
                              onAttorneyChange={setIsAttorney}
                              is1099Trackable={is1099Trackable}
                              onTrackableChange={setIs1099Trackable}
                            />
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                className="rounded border px-3 py-1.5 text-xs hover:bg-muted/40"
                                onClick={() => setEditingId(null)}
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={saving}
                                className="rounded bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                                onClick={() => void save(vendor.id)}
                              >
                                {saving ? 'Saving…' : 'Save tax profile'}
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </section>
  )
}
