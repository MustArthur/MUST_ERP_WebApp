import { create } from 'zustand'
import {
  Supplier,
  PurchaseReceipt,
  PurchaseReceiptItem,
  ReceiptStatus,
  QCStatusSummary,
  ReceiptFilterState,
  CreatePurchaseReceiptInput,
  UpdatePurchaseReceiptInput,
  ReceivingDashboard,
} from '@/types/receiving'
import { useInventoryStore } from './inventory-store'
import { useQualityStore } from './quality-store'
import {
  mockSuppliers,
  calculateReceiptTotal,
} from '@/lib/mock-data/receiving'
import { delay } from '@/lib/utils'
import { ReceivingService } from '@/lib/services/receiving-service'
import { QCService } from '@/lib/services/qc-service'
import { createClient } from '@/lib/supabase/client'
import { receiveStock } from '@/lib/api/inventory'
import { convertToStockUnits, voidTransaction, getActiveTransactionsByReference } from '@/lib/api/inventory-transactions'

const supabase = createClient()


// ==========================================
// Store State Interface
// ==========================================

interface ReceivingState {
  // Data
  suppliers: Supplier[]
  receipts: PurchaseReceipt[]

  // Selected Items
  selectedReceipt: PurchaseReceipt | null

  // UI State
  isLoading: boolean
  error: string | null
  receiptFilters: ReceiptFilterState

  // Supplier Actions
  fetchSuppliers: () => Promise<void>

  // Receipt Actions
  fetchReceipts: () => Promise<void>
  createReceipt: (input: CreatePurchaseReceiptInput) => Promise<PurchaseReceipt>
  updateReceipt: (id: string, input: UpdatePurchaseReceiptInput) => Promise<PurchaseReceipt>
  submitReceipt: (id: string) => Promise<PurchaseReceipt>
  completeReceipt: (id: string) => Promise<PurchaseReceipt>
  cancelReceipt: (id: string) => Promise<void>
  fixQCStatusForCancelledReceipt: (id: string) => Promise<void>
  bulkDeleteReceipts: (ids: string[]) => Promise<{ succeeded: string[]; failed: string[] }>

  // QC Integration
  updateItemQCStatus: (receiptId: string, itemId: string, status: 'PASSED' | 'FAILED', qcInspectionId?: string) => Promise<void>

  // Filter Actions
  setReceiptFilters: (filters: Partial<ReceiptFilterState>) => void
  resetFilters: () => void

  // Selection Actions
  setSelectedReceipt: (receipt: PurchaseReceipt | null) => void

  // Dashboard
  getDashboard: () => ReceivingDashboard

  // UI Actions
  clearError: () => void
}

// ==========================================
// Default Filters
// ==========================================

const defaultReceiptFilters: ReceiptFilterState = {
  search: '',
  status: 'all',
  qcStatus: 'all',
  supplierId: 'all',
}

// ==========================================
// In-memory Storage
// ==========================================

// Mock data removed in favor of Supabase integration

// ==========================================
// Store Implementation
// ==========================================

export const useReceivingStore = create<ReceivingState>((set, get) => ({
  // Initial State
  suppliers: [],
  receipts: [],
  selectedReceipt: null,
  isLoading: false,
  error: null,
  receiptFilters: defaultReceiptFilters,

  // ==========================================
  // Supplier Actions
  // ==========================================

  fetchSuppliers: async () => {
    set({ isLoading: true, error: null })
    try {
      const { data, error } = await supabase.from('suppliers').select('*').eq('is_active', true)
      if (error) throw error

      const mappedSuppliers: Supplier[] = data?.map(s => ({
        id: s.id,
        code: s.code,
        name: s.name,
        contactPerson: s.contact_name || undefined,
        phone: s.phone || undefined,
        email: s.email || undefined,
        address: s.address || undefined,
        status: s.is_active ? 'ACTIVE' : 'INACTIVE',
        createdAt: s.created_at,
        updatedAt: s.updated_at
      })) || []

      set({ suppliers: mappedSuppliers, isLoading: false })
    } catch (error) {
      console.error('Failed to fetch suppliers:', error)
      set({ error: 'ไม่สามารถโหลดข้อมูล Supplier ได้', isLoading: false })
    }
  },

  // ==========================================
  // Receipt Actions
  // ==========================================

  fetchReceipts: async () => {
    set({ isLoading: true, error: null })
    try {
      const receipts = await ReceivingService.getReceipts()
      set({ receipts, isLoading: false })
    } catch (error) {
      console.error('Failed to fetch receipts:', error)
      set({ error: 'ไม่สามารถโหลดข้อมูลใบรับได้', isLoading: false })
    }
  },

  createReceipt: async (input: CreatePurchaseReceiptInput) => {
    set({ isLoading: true, error: null })
    try {
      const newReceipt = await ReceivingService.createReceipt(input)
      const { receipts } = get()
      set({ receipts: [newReceipt, ...receipts], isLoading: false })

      // No items require QC → auto-submit so it lands as COMPLETED immediately,
      // skipping DRAFT + manual "ส่งตรวจ QC". Items requiring QC keep the
      // existing DRAFT → submit → PENDING_QC → COMPLETED flow untouched.
      if (newReceipt.qcStatus === 'NOT_REQUIRED') {
        try {
          return await get().submitReceipt(newReceipt.id)
        } catch (submitError) {
          // Receipt row already exists (still DRAFT) — don't surface this as a
          // "create failed" error, or the form stays open and the user could
          // create a duplicate receipt by retrying.
          console.error('Auto-submit after create failed, receipt left as DRAFT for retry:', submitError)
          return newReceipt
        }
      }

      return newReceipt
    } catch (error) {
      console.error('Failed to create receipt:', error)
      set({ error: 'ไม่สามารถสร้างใบรับได้', isLoading: false })
      throw error
    }
  },

  updateReceipt: async (id: string, input: UpdatePurchaseReceiptInput) => {
    set({ isLoading: true, error: null })
    try {
      const updated = await ReceivingService.updateReceipt(id, input)
      const { receipts } = get()
      set({
        receipts: receipts.map(r => r.id === id ? updated : r),
        isLoading: false
      })
      return updated
    } catch (error) {
      console.error('Failed to update receipt:', error)
      set({ error: 'ไม่สามารถอัพเดทใบรับได้', isLoading: false })
      throw error
    }
  },

  submitReceipt: async (id: string) => {
    set({ isLoading: true, error: null })
    try {
      // Get current receipt to check if any items require QC
      const receipt = await ReceivingService.getReceiptById(id)
      if (!receipt) throw new Error('Receipt not found')

      // Fail on an unconvertible unit now, before any status changes
      await convertToStockUnits(receipt.items.map(i => ({ itemId: i.itemId, qty: i.qtyReceived, uomId: i.uomId })))

      // Check if any items need QC
      const itemsRequiringQC = receipt.items.filter(item => item.qcStatus === 'PENDING')

      if (itemsRequiringQC.length > 0) {
        // Has items requiring QC → set status to PENDING_QC
        await ReceivingService.updateStatus(id, 'PENDING_QC', 'PENDING')

        // Auto-create QC Inspections for each item requiring QC
        for (const item of itemsRequiringQC) {
          try {
            const inspection = await QCService.createInspectionForReceipt({
              receiptId: receipt.id,
              receiptCode: receipt.code,
              itemId: item.itemId,
              itemName: item.item?.name,
              itemCode: item.item?.code,
              batchNo: item.batchNo,
              qty: item.qtyReceived,
              warehouseId: item.warehouseId
            })

            // Link inspection back to receipt item
            await ReceivingService.updateReceiptItemQC(
              receipt.id,
              item.id,
              'PENDING',
              inspection.id
            )
          } catch (qcError) {
            console.error('Failed to create QC inspection for item:', item.itemId, qcError)
            // Continue with other items even if one fails
          }
        }

        // Refresh quality store so quality page shows new inspections
        useQualityStore.getState().fetchInspections()
      } else {
        // No items requiring QC → update stock first, then mark COMPLETED.
        // Stock is received before the status flips so a failure here leaves
        // the receipt retryable as DRAFT instead of a broken COMPLETED record.
        await receiveStock({
          receiptId: receipt.id,
          receiptCode: receipt.code,
          items: receipt.items.map(item => ({
            itemId: item.itemId,
            warehouseId: item.warehouseId,
            qty: item.qtyReceived,
            unitPrice: item.unitPrice,
            batchNo: item.batchNo,
            mfgDate: item.mfgDate,
            expDate: item.expDate,
            uomId: item.uomId
          }))
        })

        await ReceivingService.updateStatus(id, 'COMPLETED', 'NOT_REQUIRED')
      }

      // Fetch updated receipt
      const updated = await ReceivingService.getReceiptById(id)
      if (!updated) throw new Error('Failed to fetch updated receipt')

      const { receipts } = get()
      set({
        receipts: receipts.map(r => r.id === id ? updated : r),
        isLoading: false
      })
      return updated
    } catch (error) {
      console.error('Failed to submit receipt:', error)
      set({ error: 'ไม่สามารถยืนยันใบรับได้', isLoading: false })
      throw error
    }
  },

  completeReceipt: async (id: string) => {
    set({ isLoading: true, error: null })
    try {
      // Get receipt first to update stock
      const receipt = await ReceivingService.getReceiptById(id)
      if (!receipt) throw new Error('Receipt not found')

      // Fail on an unconvertible unit now, before any status changes
      await convertToStockUnits(receipt.items.map(i => ({ itemId: i.itemId, qty: i.qtyReceived, uomId: i.uomId })))

      // Update status to COMPLETED
      await ReceivingService.updateStatus(id, 'COMPLETED')

      // Update stock for items that passed QC (or all items if QC not required)
      // Include PARTIAL status (partial pass) - will use qtyAccepted
      const itemsToReceive = receipt.items.filter(item =>
        item.qcStatus === 'PASSED' ||
        item.qcStatus === 'PARTIAL' ||
        item.qcStatus === 'NOT_REQUIRED'
      )

      if (itemsToReceive.length > 0) {
        await receiveStock({
          receiptId: receipt.id,
          receiptCode: receipt.code,
          items: itemsToReceive.map(item => ({
            itemId: item.itemId,
            warehouseId: item.warehouseId,
            qty: item.qtyAccepted > 0 ? item.qtyAccepted : item.qtyReceived,
            unitPrice: item.unitPrice,
            batchNo: item.batchNo,
            mfgDate: item.mfgDate,
            expDate: item.expDate,
            uomId: item.uomId
          }))
        })
      }

      // Fetch updated receipt
      const updated = await ReceivingService.getReceiptById(id)
      if (!updated) throw new Error('Receipt not found after update')

      const { receipts } = get()
      set({
        receipts: receipts.map(r => r.id === id ? updated : r),
        isLoading: false
      })
      return updated
    } catch (error) {
      console.error('Failed to complete receipt:', error)
      set({ error: 'ไม่สามารถปิดใบรับได้', isLoading: false })
      throw error
    }
  },

  cancelReceipt: async (id: string) => {
    set({ isLoading: true, error: null })
    try {
      // 1. Cancel any pending QC Inspections associated with this receipt
      try {
        await QCService.cancelInspectionsBySource('PURCHASE_RECEIPT', id)
      } catch (qcError) {
        console.error('Failed to cancel QC inspections:', qcError)
        // Continue with receipt cancellation even if QC cancellation fails
      }

      // 2. Cancel the receipt (also clear QC status)
      await ReceivingService.updateStatus(id, 'CANCELLED', 'NOT_REQUIRED')

      const { receipts } = get()
      set({
        receipts: receipts.map(r => r.id === id ? { ...r, status: 'CANCELLED' } : r),
        isLoading: false
      })

      // 3. Refresh Quality Store to reflect cancelled inspections
      useQualityStore.getState().fetchInspections()
    } catch (error) {
      console.error('Failed to cancel receipt:', error)
      set({ error: 'ไม่สามารถยกเลิกใบรับได้', isLoading: false })
      throw error
    }
  },

  fixQCStatusForCancelledReceipt: async (id: string) => {
    set({ isLoading: true, error: null })
    try {
      // 1. Cancel any pending QC Inspections associated with this receipt
      try {
        await QCService.cancelInspectionsBySource('PURCHASE_RECEIPT', id)
      } catch (qcError) {
        console.error('Failed to cancel QC inspections:', qcError)
        // Continue even if QC cancellation fails
      }

      // 2. Update only the QC status (status remains CANCELLED)
      await ReceivingService.updateStatus(id, 'CANCELLED', 'NOT_REQUIRED')

      // 3. Update local state
      const { receipts } = get()
      set({
        receipts: receipts.map(r => r.id === id ? { ...r, qcStatus: 'NOT_REQUIRED' as QCStatusSummary } : r),
        isLoading: false
      })

      // 4. Refresh Quality Store to reflect cancelled inspections
      useQualityStore.getState().fetchInspections()
    } catch (error) {
      console.error('Failed to fix QC status:', error)
      set({ error: 'ไม่สามารถแก้ไขสถานะ QC ได้', isLoading: false })
      throw error
    }
  },

  bulkDeleteReceipts: async (ids: string[]) => {
    set({ isLoading: true, error: null })
    const succeeded: string[] = []
    const failed: string[] = []

    for (const id of ids) {
      try {
        // 1. Reverse any stock this receipt added (skip transactions already voided)
        const transactions = await getActiveTransactionsByReference('PURCHASE_RECEIPT', id)
        for (const tx of transactions) {
          await voidTransaction(tx.id)
        }

        // 2. Cancel any linked QC inspections regardless of status
        await QCService.cancelAllInspectionsBySource('PURCHASE_RECEIPT', id)

        // 3. Delete the receipt itself (cascades to purchase_receipt_items)
        await ReceivingService.deleteReceipt(id)

        succeeded.push(id)
      } catch (err) {
        console.error(`Failed to delete receipt ${id}:`, err)
        failed.push(id)
      }
    }

    const { receipts } = get()
    set({
      receipts: receipts.filter(r => !succeeded.includes(r.id)),
      isLoading: false,
      error: failed.length > 0 ? `ลบไม่สำเร็จ ${failed.length} รายการ` : null
    })

    // Refresh Quality Store to reflect cancelled inspections
    useQualityStore.getState().fetchInspections()

    return { succeeded, failed }
  },

  // ==========================================
  // QC Integration
  // ==========================================

  updateItemQCStatus: async (receiptId: string, itemId: string, status: 'PASSED' | 'FAILED', qcInspectionId?: string) => {
    set({ isLoading: true, error: null })
    try {
      await ReceivingService.updateReceiptItemQC(receiptId, itemId, status, qcInspectionId)

      const updated = await ReceivingService.getReceiptById(receiptId)
      if (!updated) throw new Error('Receipt not found after update')

      const { receipts } = get()
      set({
        receipts: receipts.map(r => r.id === receiptId ? updated : r),
        isLoading: false
      })
    } catch (error) {
      console.error('Failed to update QC status:', error)
      set({ error: 'ไม่สามารถอัพเดทสถานะ QC ได้', isLoading: false })
      throw error
    }
  },

  // ==========================================
  // Filter Actions
  // ==========================================

  setReceiptFilters: (filters: Partial<ReceiptFilterState>) => {
    set(state => ({
      receiptFilters: { ...state.receiptFilters, ...filters },
    }))
  },

  resetFilters: () => {
    set({ receiptFilters: defaultReceiptFilters })
  },

  // ==========================================
  // Selection Actions
  // ==========================================

  setSelectedReceipt: (receipt: PurchaseReceipt | null) => {
    set({ selectedReceipt: receipt })
  },

  // ==========================================
  // Dashboard
  // ==========================================

  getDashboard: (): ReceivingDashboard => {
    const { receipts } = get()
    const today = new Date().toISOString().split('T')[0]

    const todayReceipts = receipts.filter(r => r.receiptDate === today)
    const pendingQC = receipts.filter(r => r.qcStatus === 'PENDING')
    const todayPassed = todayReceipts.filter(r => r.qcStatus === 'PASSED' || r.qcStatus === 'NOT_REQUIRED')
    const todayFailed = todayReceipts.filter(r => r.qcStatus === 'FAILED')

    return {
      todayCount: todayReceipts.length,
      pendingQCCount: pendingQC.length,
      passedCount: todayPassed.length,
      failedCount: todayFailed.length,
      totalValue: todayReceipts.reduce((sum, r) => sum + r.totalAmount, 0),
      recentReceipts: receipts.slice(-5).reverse(),
    }
  },

  // ==========================================
  // UI Actions
  // ==========================================

  clearError: () => {
    set({ error: null })
  },
}))

// ==========================================
// Selector Hooks
// ==========================================

export function useFilteredReceipts() {
  const { receipts, receiptFilters } = useReceivingStore()

  return receipts.filter(receipt => {
    // Search filter
    if (receiptFilters.search) {
      const search = receiptFilters.search.toLowerCase()
      const matchCode = receipt.code.toLowerCase().includes(search)
      const matchSupplier = receipt.supplier?.name.toLowerCase().includes(search)
      const matchPO = receipt.poNumber?.toLowerCase().includes(search)
      if (!matchCode && !matchSupplier && !matchPO) return false
    }

    // Status filter
    if (receiptFilters.status !== 'all' && receipt.status !== receiptFilters.status) {
      return false
    }

    // QC Status filter
    if (receiptFilters.qcStatus !== 'all' && receipt.qcStatus !== receiptFilters.qcStatus) {
      return false
    }

    // Supplier filter
    if (receiptFilters.supplierId !== 'all' && receipt.supplierId !== receiptFilters.supplierId) {
      return false
    }

    // Date filters
    if (receiptFilters.dateFrom && receipt.receiptDate < receiptFilters.dateFrom) {
      return false
    }
    if (receiptFilters.dateTo && receipt.receiptDate > receiptFilters.dateTo) {
      return false
    }

    return true
  })
}
