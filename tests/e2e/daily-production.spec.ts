import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'

// The database is production, so every daily-production endpoint is answered here
// and nothing is ever written. Recipes come from the real (read-only) API.
const CODE = 'BOM-CK-CACAO'
const NAME = 'อกไก่ปั่น รสคาเคา'

type Run = Record<string, unknown> & { recipe_code: string; status: string }

async function mockApi(page: Page, level: 'edit' | 'view') {
    const state = { runs: [] as Run[], confirmed: null as Record<string, unknown> | null }

    // Any write that slips past the mocks below fails instead of reaching production
    await page.route(/supabase\.co\/rest\/v1\//, route =>
        ['GET', 'HEAD', 'OPTIONS'].includes(route.request().method()) || /\/rpc\/erp_(my_access|log_activity)/.test(route.request().url())
            ? route.fallback()
            : route.abort()
    )
    await page.route('**/rest/v1/rpc/erp_my_access', route =>
        route.fulfill({ json: { status: 'active', is_admin: false, permissions: { production: level } } })
    )
    await page.route('**/rest/v1/production_recipe_prefs*', route => route.fulfill({ json: [] }))
    await page.route('**/rest/v1/daily_productions*', route => {
        const date = new URL(route.request().url()).searchParams.getAll('production_date')[0]?.slice(4)
        return route.fulfill({ json: state.runs.filter(r => r.production_date === date) })
    })
    await page.route('**/rest/v1/rpc/erp_save_daily_plan', route => {
        const { p_date, p_lines } = route.request().postDataJSON()
        for (const l of p_lines) {
            state.runs = state.runs.filter(r => r.recipe_code !== l.recipe_code)
            state.runs.push({
                id: 'run-1', production_date: p_date, recipe_code: l.recipe_code, planned_batches: l.batches,
                actual_batches: null, status: 'PLANNED', note: null, confirmed_at: null,
            })
        }
        return route.fulfill({ status: 204 })
    })
    await page.route('**/rest/v1/rpc/erp_material_requirements', route => {
        const n = route.request().postDataJSON().p_lines[0].batches
        const row = (item_code: string, required: number | null, on_hand: number, status = 'OK', via: string | null = null) => ({
            item_id: item_code, item_code, item_name: item_code.slice(3), uom_code: 'KG', warehouse_name: 'Dry Store',
            required_qty: required, on_hand, other_on_hand: 0, status, via, last_count_date: null,
        })
        return route.fulfill({
            json: [
                row('RM-CMC', 0.02 * n, 75),
                row('RM-CHICKEN', 6 * n, 10, 'OK', 'SP-MRNCHICKEN'),
                row('RM-WATER', 10 * n, 0, 'UNTRACKED'),
                row('SP-ALMONDMILK', 0.5 * n, 0, 'NO_CONVERSION'),
            ],
        })
    })
    await page.route('**/rest/v1/rpc/erp_confirm_daily_production', route => {
        state.confirmed = route.request().postDataJSON()
        state.runs = state.runs.map(r => ({ ...r, status: 'DONE', actual_batches: state.confirmed!.p_actual_batches }))
        return route.fulfill({ json: { deducted: 2 } })
    })
    await page.route('**/rest/v1/rpc/erp_cancel_daily_production', route => {
        state.runs = state.runs.map(r => ({ ...r, status: 'PLANNED', actual_batches: null }))
        return route.fulfill({ status: 204 })
    })
    await page.route('**/rest/v1/rpc/erp_daily_stock_summary', route =>
        route.fulfill({
            json: [{
                item_id: 'x', item_code: 'RM-CHICKEN', item_name: 'Fresh Chicken', uom_code: 'KG',
                opening: 10, received: 0, used: 18, adjusted: 0, closing: -8, min_stock: 0,
            }],
        })
    )
    return state
}

for (const [label, viewport] of [['desktop', { width: 1280, height: 800 }], ['mobile', { width: 393, height: 851 }]] as const) {
    test(`ผลิตวันนี้ (${label}): วางแผน ยืนยัน และยกเลิก`, async ({ page, problems }, testInfo) => {
        await page.setViewportSize(viewport)
        const state = await mockApi(page, 'edit')
        await page.goto('/production')

        const batches = page.getByLabel(`จำนวน Batch ${NAME}`, { exact: true })
        await batches.fill('2')
        await page.getByRole('button', { name: `เพิ่ม ${NAME}`, exact: true }).click()
        await expect(batches).toHaveValue('3')
        await expect(page.getByText('ขาด 8 KG')).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath('plan.png'), fullPage: true })

        await page.getByRole('button', { name: 'บันทึกแผน' }).click()
        await expect(page.getByText('มีการแก้ไขที่ยังไม่บันทึก')).toBeHidden()
        expect(state.runs).toHaveLength(1)
        expect(state.runs[0]).toMatchObject({ recipe_code: CODE, planned_batches: 3 })

        await page.getByRole('button', { name: 'ผลิตแล้ว', exact: true }).click()
        const dialog = page.getByRole('dialog')
        const submit = dialog.getByRole('button', { name: 'ยืนยันและตัดสต็อก' })
        await expect(dialog.getByText('ขาด 8 KG')).toBeVisible()
        await expect(submit).toBeDisabled()
        await dialog.getByRole('checkbox').check()
        await expect(submit).toBeEnabled()
        await page.screenshot({ path: testInfo.outputPath('confirm.png') })
        // A changed quantity needs a fresh acceptance
        await dialog.getByLabel('จำนวน Batch ที่ผลิตจริง').fill('2')
        await expect(dialog.getByText('ขาด 2 KG')).toBeVisible()
        await expect(submit).toBeDisabled()
        await dialog.getByRole('checkbox').check()
        await submit.click()
        await expect(page.getByText('ผลิตแล้ว 2 Batch (แผน 3)')).toBeVisible()
        expect(state.confirmed).toMatchObject({ p_id: 'run-1', p_actual_batches: 2, p_allow_negative: true })

        await page.getByRole('button', { name: 'ยกเลิก', exact: true }).click()
        await page.getByRole('button', { name: 'ยกเลิกและคืนสต็อก' }).click()
        await expect(batches).toHaveValue('3')

        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        expect(overflow).toBeLessThanOrEqual(1)

        await page.getByRole('tab', { name: 'สต็อกรายวัน' }).click()
        await expect(page.getByText('ติดลบ ควรนับสต็อก')).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath('stock.png') })
        expect(problems.errors, problems.errors.join('\n')).toEqual([])
    })
}

test('ผลิตวันนี้: สิทธิ์ดูอย่างเดียวแก้ไม่ได้', async ({ page }) => {
    await mockApi(page, 'view')
    await page.goto('/production')
    await expect(page.getByText(NAME, { exact: true })).toBeVisible()
    await expect(page.getByLabel(`จำนวน Batch ${NAME}`, { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'อัตราแปลง' })).toHaveCount(0)
})

test('อัตราแปลง: กรอกจำนวนที่ทำได้ต่อวัตถุดิบ 1 หน่วย แล้วบันทึกเป็นอัตราที่ต่ำกว่า 1', async ({ page }, testInfo) => {
    await mockApi(page, 'edit')
    let saved: Record<string, unknown> | null = null
    await page.route('**/rest/v1/material_conversions*', route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: saved ? [saved] : [] })
        saved = route.request().postDataJSON()
        return route.fulfill({ status: 201 })
    })
    await page.goto('/production')

    const dialog = page.getByRole('dialog')
    const ratio = dialog.getByLabel('จำนวนวัตถุดิบต่อ 1 L ของ Almond Milk')
    const yieldQty = dialog.getByLabel('จำนวน Almond Milk ที่ทำได้ต่อวัตถุดิบ 1 หน่วย')

    await page.getByRole('button', { name: 'อัตราแปลง' }).click()
    await dialog.getByRole('combobox').first().click()
    await page.getByPlaceholder('พิมพ์รหัสหรือชื่อ...').fill('RM-ALMOND')
    await page.getByText(/^RM-ALMOND - /).click()
    await expect(page.getByPlaceholder('พิมพ์รหัสหรือชื่อ...')).toBeHidden()
    await yieldQty.fill('115.5')
    await expect(ratio).toHaveValue('0.008658')
    await page.setViewportSize({ width: 393, height: 851 })
    await page.screenshot({ path: testInfo.outputPath('conversion-mobile.png') })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.screenshot({ path: testInfo.outputPath('conversion.png') })
    await dialog.getByRole('button', { name: 'บันทึก' }).click()
    await expect(dialog).toBeHidden()
    expect(saved).toMatchObject({ source_qty_per_unit: 0.008658 })

    // Reopening shows the number that was typed, and the other field works both ways
    await page.getByRole('button', { name: 'อัตราแปลง' }).click()
    await expect(yieldQty).toHaveValue('115.5')
    await ratio.fill('0.01')
    await expect(yieldQty).toHaveValue('100')
})

test('จัดรายการสูตร: ซ่อนรสและเรียงลำดับ แล้วจำค่าไว้', async ({ page, problems }, testInfo) => {
    await mockApi(page, 'edit')
    let saved: { recipe_code: string; sort_order: number; is_hidden: boolean }[] = []
    await page.route('**/rest/v1/production_recipe_prefs*', route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: saved })
        saved = route.request().postDataJSON()
        return route.fulfill({ status: 201 })
    })
    await page.goto('/production')
    const codes = page.locator('li p.text-xs')
    await expect(page.getByText(NAME, { exact: true })).toBeVisible()
    const before = await codes.allTextContents()

    await page.getByRole('button', { name: 'จัดรายการสูตร' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: `เลื่อน ${NAME} ขึ้น` }).click()
    await dialog.getByRole('checkbox', { name: `แสดง ${NAME}` }).uncheck()
    // Drag the last recipe to the top
    const handles = dialog.getByRole('button', { name: /^ลาก / })
    await handles.last().scrollIntoViewIfNeeded()
    await handles.last().focus()
    await page.keyboard.press('Space')
    for (let i = 1; i < before.length; i++) {
        await page.keyboard.press('ArrowUp')
        await page.waitForTimeout(60)
    }
    await page.keyboard.press('Space')
    await page.screenshot({ path: testInfo.outputPath('arrange.png') })
    await dialog.getByRole('button', { name: 'บันทึก' }).click()
    await expect(dialog).toBeHidden()

    expect(saved).toHaveLength(before.length)
    expect(saved.find(p => p.recipe_code === CODE)).toMatchObject({ is_hidden: true })
    await expect(page.getByText('ซ่อนอยู่ 1 รส')).toBeVisible()
    await expect(codes.first()).toHaveText(before[before.length - 1])

    await page.reload()
    await expect(codes.first()).toHaveText(before[before.length - 1])
    await expect(page.getByText(NAME, { exact: true })).toHaveCount(0)
    await page.setViewportSize({ width: 393, height: 851 })
    await page.getByRole('button', { name: 'จัดรายการสูตร' }).click()
    await page.screenshot({ path: testInfo.outputPath('arrange-mobile.png') })
    expect(problems.errors, problems.errors.join('\n')).toEqual([])
})
