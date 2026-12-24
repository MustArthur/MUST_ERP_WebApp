// stock_on_hand.qty_on_hand is always kept in the item's STOCK unit.
// 1 stock unit = stockConversionFactor base units (e.g. 1 BAG = 20,000 G).
// Keep in step with erp_to_stock_qty() in database/migrations/017_daily_production.sql.

export interface ItemUnits {
    baseUomCode: string
    stockUomCode?: string | null
    stockConversionFactor?: number | null
}

// How many of the second unit are in one of the first
const METRIC: Record<string, number> = {
    'KG>G': 1000,
    'G>KG': 1 / 1000,
    'L>ML': 1000,
    'ML>L': 1 / 1000,
}

// BOX and BOXES both exist in units_of_measure and mean the same thing
const normalize = (code: string) => (code === 'BOXES' ? 'BOX' : code)

/** Converts a quantity to the item's stock unit. Returns null when the units cannot be converted. */
export function toStockQty(qty: number, fromUomCode: string, item: ItemUnits): number | null {
    const from = normalize(fromUomCode)
    const base = normalize(item.baseUomCode)
    const stock = normalize(item.stockUomCode || item.baseUomCode)

    if (from === stock) return qty

    const toBase = from === base ? 1 : METRIC[`${from}>${base}`]
    if (toBase === undefined) return null
    const baseQty = qty * toBase

    if (base === stock) return baseQty
    const metric = METRIC[`${base}>${stock}`]
    if (metric !== undefined) return baseQty * metric

    // A factor of 1 between two different units means nobody has set it yet
    const factor = item.stockConversionFactor
    if (!factor || factor === 1) return null
    return baseQty / factor
}

/** stock_on_hand and inventory_transactions keep 4 decimals */
export function roundStockQty(qty: number): number {
    return Math.round(qty * 10_000) / 10_000
}
