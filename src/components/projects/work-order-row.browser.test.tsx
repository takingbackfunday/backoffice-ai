/**
 * Vendor "Add bill" surface (P0, code-level): with a vendor assigned to the
 * work order, the expanded row offers the Add bill form naming that vendor
 * (the bill API inherits `vendorId` from the work order — there is no vendor
 * picker in the bill form); without one, billing is blocked behind the
 * assign-a-vendor prompt. Interactive submit is covered by the obligations
 * PG suite; the signed-in browser eyeball remains an owner gate.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { WorkOrderRow } from './work-order-row'

const noop = vi.fn()
const vendor = { id: 'vendor-1', name: 'Acme Repairs', specialty: 'Plumbing' }

function props(overrides: Record<string, unknown> = {}) {
  return {
    wo: {
      id: 'wo-1', title: 'Fix leak', description: null, status: 'ASSIGNED', agreedCost: null,
      scheduledDate: null, vendor, bills: [],
    },
    expanded: true,
    onToggle: noop, onUpdateStatus: noop, onDelete: noop,
    vendorsList: [vendor], creatingVendor: false, newVendorName: '', onNewVendorNameChange: noop,
    newVendorSpecialty: '', onNewVendorSpecialtyChange: noop, onCreateVendor: noop, onCancelCreateVendor: noop, onSelectNewVendor: noop,
    onVendorChange: noop, savingVendor: false,
    woBilled: 0, showBillForm: false,
    billForm: { billNumber: '', amount: '', issueDate: '', dueDate: '', notes: '' },
    onBillFormChange: noop, savingBill: false, uploadingBill: false, onBillFileChange: noop,
    onSubmitBill: noop, onShowBillForm: noop, onHideBillForm: noop,
    onUpdateBillStatus: noop, onDeleteBill: noop,
    txnPickerBillId: null, unlinkedTxns: [], loadingTxns: false,
    onOpenTxnPicker: noop, onCloseTxnPicker: noop, onLinkTransaction: noop,
    ...overrides,
  }
}

describe('WorkOrderRow Add bill (P0 render proof)', () => {
  it('shows the Add bill trigger when a vendor is assigned', () => {
    const markup = renderToStaticMarkup(<WorkOrderRow {...props()} />)
    expect(markup).toContain('Add bill')
    expect(markup).not.toContain('Assign a vendor above to add bills.')
  })

  it('blocks billing behind the vendor-assignment prompt when unassigned', () => {
    const markup = renderToStaticMarkup(
      <WorkOrderRow {...props({ wo: { ...props().wo, vendor: null } })} />,
    )
    expect(markup).toContain('Assign a vendor above to add bills.')
  })

  it('renders the bill form naming the assigned vendor (vendor inherited, no picker)', () => {
    const markup = renderToStaticMarkup(<WorkOrderRow {...props({ showBillForm: true })} />)
    expect(markup).toContain('Vendor:')
    expect(markup).toContain('Acme Repairs')
    expect(markup).toContain('Amount')
    expect(markup).toContain('Issue date')
    expect(markup).toContain('>Add bill</button>')
  })
})
