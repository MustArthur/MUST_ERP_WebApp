import { supabase } from '@/lib/supabase'
import {
    Warehouse,
    StockItem,
    StockBalance,
    StockEntry,
    StockEntryItem,
    CreateWarehouseInput,
    CreateStockItemInput,
    CreateStockEntryInput,
    StockEntryStatus,
    WarehouseStockItem,
    WarehouseStockLot
} from '@/types/inventory'

// ==========================================
// Warehouse API
// ==========================================

export async function getWarehouses(): Promise<Warehouse[]> {
    const { data, error } = await supabase
        .from('warehouses')
        .select('*')
        .order('name')

    if (error) {
        console.error('Error fetching warehouses:', error)
        throw error
    }

    return data.map((w: any) => ({
        id: w.id,
        code: w.code,
        name: w.name,
        type: w.type,
        status: w.is_active ? 'ACTIVE' : 'INACTIVE',
        isQuarantine: false, // Schema doesn't have this yet, defaulting
        isDefault: w.type === 'RAW_MATERIAL', // Logic to determine default?
        temperatureControlled: w.temperature_min !== null,
        minTemp: w.temperature_min,
        maxTemp: w.temperature_max,
        location: w.address,
        createdAt: w.created_at,
        updatedAt: w.updated_at
    }))
}

export async function createWarehouse(input: CreateWarehouseInput): Promise<Warehouse> {
    const { data, error } = await supabase
        .from('warehouses')
        .insert({
            code: input.code,
            name: input.name,
            type: input.type,
            address: input.location,
            temperature_min: input.minTemp,
            temperature_max: input.maxTemp,
            is_active: true
        })
        .select()
        .single()

    if (error) throw error

    return {
        id: data.id,
        code: data.code,
        name: data.name,
        type: data.type,
        status: data.is_active ? 'ACTIVE' : 'INACTIVE',
        isQuarantine: input.isQuarantine || false,
        isDefault: input.isDefault || false,
        temperatureControlled: data.temperature_min !== null,
        minTemp: data.temperature_min,
        maxTemp: data.temperature_max,
        location: data.address,
        createdAt: data.created_at,
        updatedAt: data.updated_at
    }
}

export async function updateWarehouse(id: string, input: Partial<CreateWarehouseInput>): Promise<Warehouse> {
    const updateData: any = {}
    if (input.code) updateData.code = input.code
    if (input.name) updateData.name = input.name
    if (input.type) updateData.type = input.type
    if (input.location) updateData.address = input.location
    if (input.minTemp !== undefined) updateData.temperature_min = input.minTemp
    if (input.maxTemp !== undefined) updateData.temperature_max = input.maxTemp

    const { data, error } = await supabase
        .from('warehouses')
        .update(updateData)
        .eq('id', id)
        .select()
        .single()

    if (error) throw error

    return {
        id: data.id,
        code: data.code,
        name: data.name,
        type: data.type,
        status: data.is_active ? 'ACTIVE' : 'INACTIVE',
        isQuarantine: input.isQuarantine || false,
        isDefault: input.isDefault || false,
        temperatureControlled: data.temperature_min !== null,
        minTemp: data.temperature_min,
        maxTemp: data.temperature_max,
        location: data.address,
        createdAt: data.created_at,
        updatedAt: data.updated_at
    }
}

/**
 * Get all stock items in a specific warehouse with details
 */
export async function getWarehouseStock(warehouseId: string): Promise<WarehouseStockItem[]> {
    const { data, error } = await supabase
        .from('stock_on_hand')
        .select(`
            id,
            item_id,
            qty_on_hand,
            lot_id,
            items:item_id (id, code, name, last_purchase_cost, stock_conversion_factor, stock_uom:stock_uom_id(code), base_uom:base_uom_id(code)),
            lots:lot_id (id, lot_number, expiry_date, status),
            units_of_measure:uom_id (id, code, name)
        `)
        .eq('warehouse_id', warehouseId)
        .neq('qty_on_hand', 0) // negative = used more than recorded, must stay visible

    if (error) {
        console.error('Error fetching warehouse stock:', error)
        throw error
    }

    // Group by item and aggregate.
    // qty_on_hand may be stored in base unit (G) or stock unit (BAG) depending on when it was received.
    // last_purchase_cost is always per base unit (confirmed by user) — multiply by convFactor for per-stock-unit price.
    const itemMap = new Map<string, WarehouseStockItem>()

    for (const row of data || []) {
        const item = row.items as any
        const lot = row.lots as any
        const uom = row.units_of_measure as any

        if (!item) continue

        const lotUomCode = uom?.code || ''
        const baseUomCode = item.base_uom?.code || ''
        const stockUomCode = item.stock_uom?.code || baseUomCode

        // Use raw qty_on_hand as-is (same as getAllItems) to stay consistent across pages
        const displayQty = row.qty_on_hand || 0
        const displayUnitCost = item.last_purchase_cost || 0

        const lotData: WarehouseStockLot = {
            id: row.id,
            lotNumber: lot?.lot_number || null,
            qty: displayQty,
            expDate: lot?.expiry_date || null,
            status: lot?.status || 'AVAILABLE'
        }

        if (itemMap.has(item.id)) {
            const existing = itemMap.get(item.id)!
            existing.lots.push(lotData)
            existing.totalQty += displayQty
            existing.totalValue = existing.totalQty * existing.unitCost
        } else {
            itemMap.set(item.id, {
                itemId: item.id,
                itemCode: item.code,
                itemName: item.name,
                totalQty: displayQty,
                uomCode: stockUomCode || lotUomCode || 'PC',
                unitCost: displayUnitCost,
                totalValue: displayQty * displayUnitCost,
                lots: [lotData]
            })
        }
    }

    // Sort by item name
    return Array.from(itemMap.values()).sort((a, b) =>
        a.itemName.localeCompare(b.itemName, 'th')
    )
}

// ==========================================
// Stock Item API (Items)
// ==========================================

export async function getStockItems(): Promise<StockItem[]> {
    const { data, error } = await supabase
        .from('items')
        .select(`
            *,
            category:category_id (id, name, type),
            stock_uom:stock_uom_id (id, code),
            uom:base_uom_id (id, code)
        `)
        .order('name')

    if (error) {
        console.error('Error fetching items:', error)
        throw error
    }

    return data.map((item: any) => ({
        id: item.id,
        code: item.code,
        name: item.name,
        type: item.category?.type || 'RAW_MATERIAL',
        uom: item.stock_uom?.code || item.uom?.code || 'PC',
        defaultWarehouseId: item.default_warehouse_id || '',
        isActive: item.is_active !== false,
        hasBatch: item.track_lot,
        hasExpiry: item.track_expiry,
        shelfLifeDays: item.shelf_life_days,
        minStock: item.min_stock_qty,
        maxStock: item.max_stock_qty,
        reorderPoint: item.reorder_point,
        requiresQC: false, // Default for now
        costPerUnit: item.standard_cost || 0,
        createdAt: item.created_at,
        updatedAt: item.updated_at
    }))
}

export async function createStockItem(input: CreateStockItemInput): Promise<StockItem> {
    // 1. Get or Create Category
    // For simplicity, we assume categories exist or use a default.
    // Real implementation should probably select category ID from UI.
    // Here we'll just try to find a category by type or use first one.
    const { data: categories } = await supabase
        .from('categories')
        .select('id')
        .eq('type', input.type)
        .limit(1)

    let categoryId = categories?.[0]?.id

    // Gets or Creates UOM
    const { data: uoms } = await supabase
        .from('units_of_measure')
        .select('id')
        .eq('code', input.uom)
        .limit(1)

    let uomId = uoms?.[0]?.id

    const { data, error } = await supabase
        .from('items')
        .insert({
            code: input.code,
            name: input.name,
            category_id: categoryId,
            base_uom_id: uomId,
            track_lot: input.hasBatch,
            track_expiry: input.hasExpiry,
            shelf_life_days: input.shelfLifeDays,
            min_stock_qty: input.minStock,
            max_stock_qty: input.maxStock,
            reorder_point: input.reorderPoint,
            standard_cost: input.costPerUnit
        })
        .select(`*, category:categories(type), uom:units_of_measure(code)`)
        .single()

    if (error) throw error

    return {
        id: data.id,
        code: data.code,
        name: data.name,
        type: data.category?.type || input.type,
        uom: data.uom?.code || input.uom,
        defaultWarehouseId: input.defaultWarehouseId,
        hasBatch: data.track_lot,
        hasExpiry: data.track_expiry,
        shelfLifeDays: data.shelf_life_days,
        minStock: data.min_stock_qty,
        maxStock: data.max_stock_qty,
        reorderPoint: data.reorder_point,
        requiresQC: input.requiresQC || false,
        costPerUnit: data.standard_cost,
        createdAt: data.created_at,
        updatedAt: data.updated_at
    }
}

export async function updateStockItem(id: string, input: Partial<CreateStockItemInput>): Promise<StockItem> {
    const updateData: any = {}
    if (input.code) updateData.code = input.code
    if (input.name) updateData.name = input.name
    if (input.hasBatch !== undefined) updateData.track_lot = input.hasBatch
    if (input.hasExpiry !== undefined) updateData.track_expiry = input.hasExpiry
    if (input.minStock !== undefined) updateData.min_stock_qty = input.minStock
    if (input.maxStock !== undefined) updateData.max_stock_qty = input.maxStock
    if (input.costPerUnit !== undefined) updateData.standard_cost = input.costPerUnit

    const { data, error } = await supabase
        .from('items')
        .update(updateData)
        .eq('id', id)
        .select(`*, category:categories(type), uom:units_of_measure(code)`)
        .single()

    if (error) throw error

    return {
        id: data.id,
        code: data.code,
        name: data.name,
        type: data.category?.type,
        uom: data.uom?.code,
        defaultWarehouseId: input.defaultWarehouseId || '', // Persist previous logic?
        hasBatch: data.track_lot,
        hasExpiry: data.track_expiry,
        shelfLifeDays: data.shelf_life_days,
        minStock: data.min_stock_qty,
        maxStock: data.max_stock_qty,
        reorderPoint: data.reorder_point,
        requiresQC: input.requiresQC || false,
        costPerUnit: data.standard_cost,
        createdAt: data.created_at,
        updatedAt: data.updated_at
    }
}

// ==========================================
// Stock Balance API
// ==========================================

export async function getStockBalances(): Promise<StockBalance[]> {
    const { data, error } = await supabase
        .from('stock_on_hand')
        .select(`
            *,
            item:items(code, name, base_uom_id),
            warehouse:warehouses(id, name),
            lot:lots(lot_number, expiry_date, manufactured_date),
            uom:units_of_measure(code)
        `)

    if (error) {
        console.error('Error fetching stock balances:', error)
        throw error
    }

    return data.map((b: any) => ({
        id: b.id,
        itemId: b.item_id,
        warehouseId: b.warehouse_id,
        batchNo: b.lot?.lot_number,
        qty: b.qty_on_hand,
        uom: b.uom?.code || 'PC', // fallback
        mfgDate: b.lot?.manufactured_date,
        expDate: b.lot?.expiry_date,
        status: 'AVAILABLE', // Default to available as per schema structure
        lastUpdated: b.updated_at
    }))
}

// ==========================================
// Stock Entry API
// ==========================================

export async function getStockEntries(): Promise<StockEntry[]> {
    const { data, error } = await supabase
        .from('stock_entries')
        .select(`
            *,
            items:stock_entry_items(*)
        `)
        .order('created_at', { ascending: false })

    if (error) {
        console.error('Error fetching stock entries:', error)
        throw error
    }

    return data.map((e: any) => ({
        id: e.id,
        code: e.code,
        type: e.type,
        status: e.status,
        postingDate: e.posting_date,
        postingTime: e.posting_time,
        sourceDocType: e.source_doc_type,
        sourceDocId: e.source_doc_id,
        remarks: e.remarks,
        isQCRequired: e.is_qc_required,
        isQCPassed: e.is_qc_passed,
        createdBy: e.created_by,
        createdAt: e.created_at,
        updatedAt: e.updated_at,
        items: e.items.map((i: any) => ({
            id: i.id,
            lineNo: i.line_no,
            itemId: i.item_id,
            qty: i.qty,
            uom: i.uom,
            batchNo: i.batch_no,
            fromWarehouseId: i.from_warehouse_id,
            toWarehouseId: i.to_warehouse_id,
            unitCost: i.unit_cost,
            totalCost: i.total_cost
        }))
    }))
}

export async function createStockEntry(input: CreateStockEntryInput): Promise<StockEntry> {
    // 1. Create Entry Header
    const { data: entry, error: entryError } = await supabase
        .from('stock_entries')
        .insert({
            code: `SE-${Date.now()}`, // Temporary code generation
            type: input.type,
            status: 'DRAFT',
            posting_date: input.postingDate,
            posting_time: new Date().toTimeString().split(' ')[0], // HH:MM:SS
            source_doc_type: input.sourceDocType,
            source_doc_id: input.sourceDocId,
            remarks: input.remarks,
            created_by: 'System' // Replace with auth user later
        })
        .select()
        .single()

    if (entryError) throw entryError

    // 2. Create Entry Items
    const itemsToInsert = input.items.map((item, index) => ({
        stock_entry_id: entry.id,
        line_no: index + 1,
        item_id: item.itemId,
        qty: item.qty,
        uom: item.uom, // Storing string for now
        batch_no: item.batchNo,
        from_warehouse_id: item.fromWarehouseId,
        to_warehouse_id: item.toWarehouseId,
        mfg_date: item.mfgDate,
        exp_date: item.expDate,
        unit_cost: item.unitCost
    }))

    const { data: items, error: itemsError } = await supabase
        .from('stock_entry_items')
        .insert(itemsToInsert)
        .select()

    if (itemsError) throw itemsError

    return {
        id: entry.id,
        code: entry.code,
        type: entry.type as any,
        status: entry.status,
        postingDate: entry.posting_date,
        postingTime: entry.posting_time,
        items: items.map((i: any) => ({
            id: i.id,
            lineNo: i.line_no,
            itemId: i.item_id,
            qty: i.qty,
            uom: i.uom,
            batchNo: i.batch_no,
            fromWarehouseId: i.from_warehouse_id,
            toWarehouseId: i.to_warehouse_id,
            unitCost: i.unit_cost
        })),
        createdAt: entry.created_at,
        updatedAt: entry.updated_at,
        isQCRequired: false,
        createdBy: entry.created_by
    }
}

export async function updateStockEntryStatus(id: string, status: StockEntryStatus): Promise<void> {
    const { error } = await supabase
        .from('stock_entries')
        .update({ status })
        .eq('id', id)

    if (error) throw error
}

export async function adjustStock(input: {
    itemId: string
    warehouseId: string
    lotId?: string | null
    quantityChange: number
    uomId?: string // Required for new records
}): Promise<void> {
    // 1. Find existing record
    let query = supabase
        .from('stock_on_hand')
        .select('*')
        .eq('item_id', input.itemId)
        .eq('warehouse_id', input.warehouseId)

    if (input.lotId) {
        query = query.eq('lot_id', input.lotId)
    } else {
        query = query.is('lot_id', null)
    }

    const { data: existing, error: fetchError } = await query.maybeSingle()

    if (fetchError) {
        throw fetchError
    }

    if (existing) {
        // Update
        const newQty = existing.qty_on_hand + input.quantityChange
        const { error: updateError } = await supabase
            .from('stock_on_hand')
            .update({ qty_on_hand: newQty })
            .eq('id', existing.id)

        if (updateError) throw updateError
    } else {
        // Insert
        // Ensure we have UOM (if not provided, default to piece or check item)
        // Ignoring UOM check for now if missing, assuming not-null constraint will catch it

        const { error: insertError } = await supabase
            .from('stock_on_hand')
            .insert({
                item_id: input.itemId,
                warehouse_id: input.warehouseId,
                lot_id: input.lotId,
                qty_on_hand: input.quantityChange,
                qty_reserved: 0,
                uom_id: input.uomId
            })

        if (insertError) throw insertError
    }
}

// ==========================================
// Receive Stock from Purchase Receipt
// ==========================================

export interface ReceiveStockInput {
    receiptId: string
    receiptCode: string
    items: {
        itemId: string
        warehouseId: string
        qty: number
        unitPrice: number
        batchNo?: string
        mfgDate?: string
        expDate?: string
        uomId?: string
    }[]
}

export async function receiveStock(input: ReceiveStockInput): Promise<void> {
    // Import createTransaction dynamically to avoid circular dependency
    const { createTransaction } = await import('./inventory-transactions')

    for (const item of input.items) {
        // 1. Create or update Lot if batch number exists
        let lotId: string | null = null
        if (item.batchNo) {
            // Try to find existing lot
            const { data: existingLot } = await supabase
                .from('lots')
                .select('id')
                .eq('item_id', item.itemId)
                .eq('lot_number', item.batchNo)
                .maybeSingle()

            if (existingLot) {
                lotId = existingLot.id
            } else {
                // Create new lot
                const { data: newLot, error: lotError } = await supabase
                    .from('lots')
                    .insert({
                        item_id: item.itemId,
                        lot_number: item.batchNo,
                        manufactured_date: item.mfgDate || null,
                        expiry_date: item.expDate || null,
                        initial_qty: item.qty,
                        status: 'AVAILABLE'
                    })
                    .select('id')
                    .single()

                if (lotError) {
                    console.error('Error creating lot:', lotError)
                } else {
                    lotId = newLot.id
                }
            }
        }

        // 2. Create inventory transaction (this also updates stock_on_hand)
        await createTransaction({
            transactionType: 'RECEIVE',
            itemId: item.itemId,
            lotId: lotId || undefined,
            toWarehouseId: item.warehouseId,
            qty: item.qty,
            uomId: item.uomId,
            unitCost: item.unitPrice,
            referenceType: 'PURCHASE_RECEIPT',
            referenceId: input.receiptId,
            notes: `รับสินค้าจากใบรับ ${input.receiptCode}`
        })
    }
}

// ==========================================
// Stock Count (physical count adjustment)
// ==========================================

export interface StockCountInput {
    itemId: string
    warehouseId: string
    countedQty: number
}

export interface StockCountResult {
    item_id: string
    warehouse_id: string
    before: number
    after: number
    delta: number
}

/**
 * Set the counted quantity of items per warehouse. Runs in one DB transaction
 * (erp_set_stock_counts) — all rows apply or none do. The reason is mandatory.
 */
export async function setStockCounts(counts: StockCountInput[], reason: string): Promise<StockCountResult[]> {
    const { data, error } = await supabase.rpc('erp_set_stock_counts', {
        p_counts: counts.map(c => ({
            item_id: c.itemId,
            warehouse_id: c.warehouseId,
            counted_qty: c.countedQty,
        })),
        p_reason: reason,
    })

    if (error) {
        console.error('Error setting stock counts:', error)
        throw new Error(error.message)
    }

    return (data || []) as StockCountResult[]
}
