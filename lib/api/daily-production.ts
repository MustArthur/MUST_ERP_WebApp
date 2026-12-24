import { supabase } from '@/lib/supabase'
import {
    BatchLine,
    ConversionSourceItem,
    DailyProduction,
    DailyStockRow,
    FlavourPref,
    MaterialConversion,
    MaterialRequirement,
} from '@/types/daily-production'

function fail(context: string, error: { message: string; code?: string }): never {
    console.error(`${context}:`, error)
    // PGRST202 / PGRST205: the function or table does not exist yet
    if (error.code === 'PGRST202' || error.code === 'PGRST205') {
        throw new Error('ยังไม่ได้ติดตั้งฐานข้อมูลของหน้านี้ (migration 017)')
    }
    throw new Error(error.message)
}

const toRpcLines = (lines: BatchLine[]) =>
    lines.map(l => ({ recipe_code: l.recipeCode, batches: l.batches }))

function mapRun(r: any): DailyProduction {
    return {
        id: r.id,
        productionDate: r.production_date,
        recipeCode: r.recipe_code,
        plannedBatches: Number(r.planned_batches),
        actualBatches: r.actual_batches === null ? null : Number(r.actual_batches),
        status: r.status,
        note: r.note,
        confirmedAt: r.confirmed_at,
    }
}

/** Live rows (planned or confirmed) between two dates, inclusive */
export async function getDailyProductions(from: string, to: string): Promise<DailyProduction[]> {
    const { data, error } = await supabase
        .from('daily_productions')
        .select('*')
        .gte('production_date', from)
        .lte('production_date', to)
        .neq('status', 'CANCELLED')
        .order('recipe_code')
    if (error) fail('Error fetching daily productions', error)
    return (data || []).map(mapRun)
}

/** The most recent earlier day that has a plan */
export async function getPreviousPlan(before: string): Promise<DailyProduction[]> {
    const { data, error } = await supabase
        .from('daily_productions')
        .select('production_date')
        .lt('production_date', before)
        .neq('status', 'CANCELLED')
        .order('production_date', { ascending: false })
        .limit(1)
    if (error) fail('Error fetching previous plan', error)
    const date = data?.[0]?.production_date
    return date ? getDailyProductions(date, date) : []
}

export async function saveDailyPlan(date: string, lines: BatchLine[]): Promise<void> {
    const { error } = await supabase.rpc('erp_save_daily_plan', { p_date: date, p_lines: toRpcLines(lines) })
    if (error) fail('Error saving daily plan', error)
}

export async function getMaterialRequirements(lines: BatchLine[]): Promise<MaterialRequirement[]> {
    if (lines.length === 0) return []
    const { data, error } = await supabase.rpc('erp_material_requirements', { p_lines: toRpcLines(lines) })
    if (error) fail('Error fetching material requirements', error)
    return (data || []).map((r: any) => ({
        itemId: r.item_id,
        itemCode: r.item_code,
        itemName: r.item_name,
        uomCode: r.uom_code,
        warehouseName: r.warehouse_name,
        requiredQty: r.required_qty === null ? null : Number(r.required_qty),
        onHand: Number(r.on_hand),
        otherOnHand: Number(r.other_on_hand),
        status: r.status,
        via: r.via,
        lastCountDate: r.last_count_date,
    }))
}

export async function confirmDailyProduction(input: {
    id: string
    actualBatches: number
    allowNegative: boolean
    note?: string
}): Promise<void> {
    const { error } = await supabase.rpc('erp_confirm_daily_production', {
        p_id: input.id,
        p_actual_batches: input.actualBatches,
        p_allow_negative: input.allowNegative,
        p_note: input.note || null,
    })
    if (error) fail('Error confirming daily production', error)
}

export async function cancelDailyProduction(id: string): Promise<void> {
    const { error } = await supabase.rpc('erp_cancel_daily_production', { p_id: id })
    if (error) fail('Error cancelling daily production', error)
}

export async function getDailyStockSummary(date: string): Promise<DailyStockRow[]> {
    const { data, error } = await supabase.rpc('erp_daily_stock_summary', { p_date: date })
    if (error) fail('Error fetching daily stock summary', error)
    return (data || []).map((r: any) => ({
        itemId: r.item_id,
        itemCode: r.item_code,
        itemName: r.item_name,
        uomCode: r.uom_code,
        opening: Number(r.opening),
        received: Number(r.received),
        used: Number(r.used),
        adjusted: Number(r.adjusted),
        closing: Number(r.closing),
        minStock: Number(r.min_stock),
    }))
}

// ==========================================
// Semi-product -> raw material ratios
// ==========================================

export async function getFlavourPrefs(): Promise<FlavourPref[]> {
    const { data, error } = await supabase.from('production_recipe_prefs').select('recipe_code, sort_order, is_hidden')
    // Before migration 018 every recipe shows in code order, so a missing table is not an error
    if (error?.code === 'PGRST205' || error?.code === '42P01') return []
    if (error) fail('Error fetching recipe preferences', error)
    return (data || []).map(r => ({ recipeCode: r.recipe_code, sortOrder: r.sort_order, isHidden: r.is_hidden }))
}

export async function saveFlavourPrefs(prefs: FlavourPref[]): Promise<void> {
    const updatedAt = new Date().toISOString()
    const { error } = await supabase.from('production_recipe_prefs').upsert(
        prefs.map(p => ({ recipe_code: p.recipeCode, sort_order: p.sortOrder, is_hidden: p.isHidden, updated_at: updatedAt }))
    )
    if (error?.code === 'PGRST205') throw new Error('ยังไม่ได้ติดตั้งฐานข้อมูลของรายการสูตร (migration 018)')
    if (error) fail('Error saving recipe preferences', error)
}

export async function getMaterialConversions(): Promise<{
    conversions: MaterialConversion[]
    sources: ConversionSourceItem[]
}> {
    const [itemsResult, ratiosResult] = await Promise.all([
        supabase
            .from('items')
            .select('id, code, name, base_uom:base_uom_id (code), stock_uom:stock_uom_id (code)')
            .eq('is_active', true)
            .or('code.like.SP-%,code.like.RM-%')
            .order('code'),
        supabase.from('material_conversions').select('item_id, source_item_id, source_qty_per_unit'),
    ])
    if (itemsResult.error) fail('Error fetching items', itemsResult.error)
    if (ratiosResult.error) fail('Error fetching material conversions', ratiosResult.error)

    const ratios = new Map((ratiosResult.data || []).map(r => [r.item_id as string, r]))
    const items = (itemsResult.data || []).map((i: any) => ({
        id: i.id as string,
        code: i.code as string,
        name: i.name as string,
        uomCode: (i.stock_uom?.code || i.base_uom?.code || '') as string,
    }))

    return {
        conversions: items
            .filter(i => i.code.startsWith('SP-'))
            .map(i => {
                const ratio = ratios.get(i.id)
                return {
                    itemId: i.id,
                    itemCode: i.code,
                    itemName: i.name,
                    uomCode: i.uomCode,
                    sourceItemId: ratio?.source_item_id ?? null,
                    sourceQtyPerUnit: ratio ? Number(ratio.source_qty_per_unit) : null,
                }
            }),
        sources: items.filter(i => i.code.startsWith('RM-')),
    }
}

export async function saveMaterialConversion(
    itemId: string,
    sourceItemId: string,
    sourceQtyPerUnit: number
): Promise<void> {
    const { error } = await supabase.from('material_conversions').upsert({
        item_id: itemId,
        source_item_id: sourceItemId,
        source_qty_per_unit: sourceQtyPerUnit,
        updated_at: new Date().toISOString(),
    })
    if (error) fail('Error saving material conversion', error)
}
