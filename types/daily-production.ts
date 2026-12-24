export type DailyProductionStatus = 'PLANNED' | 'DONE' | 'CANCELLED'

export interface DailyProduction {
    id: string
    productionDate: string // yyyy-mm-dd
    recipeCode: string
    plannedBatches: number
    actualBatches: number | null
    status: DailyProductionStatus
    note: string | null
    confirmedAt: string | null
}

/** Keyed by recipe family code, like the planning page: it survives re-versioning */
export interface BatchLine {
    recipeCode: string
    batches: number
}

/**
 * OK            deducted on confirm
 * UNTRACKED     never deducted (water)
 * NO_CONVERSION semi-product without a raw-material ratio: skipped with a warning
 * NO_FACTOR     unit conversion not set on the item: blocks confirming
 * NO_WAREHOUSE  no default warehouse on the item: blocks confirming
 */
export type RequirementStatus = 'OK' | 'UNTRACKED' | 'NO_CONVERSION' | 'NO_FACTOR' | 'NO_WAREHOUSE'

export interface MaterialRequirement {
    itemId: string
    itemCode: string
    itemName: string
    uomCode: string
    warehouseName: string | null
    requiredQty: number | null
    onHand: number
    otherOnHand: number // outside the default warehouse, quarantine excluded
    status: RequirementStatus
    via: string | null // semi-products this raw material was converted from
    lastCountDate: string | null
}

export interface DailyStockRow {
    itemId: string
    itemCode: string
    itemName: string
    uomCode: string
    opening: number
    received: number
    used: number
    adjusted: number
    closing: number
    minStock: number
}

export interface FlavourPref {
    recipeCode: string
    sortOrder: number
    isHidden: boolean
}

export interface MaterialConversion {
    itemId: string
    itemCode: string
    itemName: string
    uomCode: string
    sourceItemId: string | null
    sourceQtyPerUnit: number | null
}

export interface ConversionSourceItem {
    id: string
    code: string
    name: string
    uomCode: string
}
