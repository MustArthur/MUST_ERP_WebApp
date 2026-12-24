import { FlavourPref, MaterialRequirement } from '@/types/daily-production'

export const MAX_BACKDATE_DAYS = 7

/** Today in Bangkok as yyyy-mm-dd, whatever the device time zone */
export function bangkokToday(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date())
}

export function addDays(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + days)
    return d.toISOString().slice(0, 10)
}

export function formatThaiDate(date: string): string {
    return new Date(`${date}T00:00:00Z`).toLocaleDateString('th-TH', { dateStyle: 'medium', timeZone: 'UTC' })
}

export function formatQty(value: number): string {
    // Avoid "-0"
    return (value || 0).toLocaleString('th-TH', { maximumFractionDigits: 4 })
}

export function isShort(m: MaterialRequirement): boolean {
    return m.status === 'OK' && (m.requiredQty ?? 0) > m.onHand
}

export function isBlocking(m: MaterialRequirement): boolean {
    return m.status === 'NO_FACTOR' || m.status === 'NO_WAREHOUSE'
}

/** Arranged recipes first; new ones follow in code order so they never go missing */
export function arrangeFlavours<T extends { code: string }>(flavours: T[], prefs: FlavourPref[]): (T & { hidden: boolean })[] {
    const byCode = new Map(prefs.map(p => [p.recipeCode, p]))
    const order = (code: string) => byCode.get(code)?.sortOrder ?? Number.MAX_SAFE_INTEGER
    // Plain comparison keeps product lines together (BOM-CK-, BOM-CKL-, BOM-CKS-); localeCompare ignores the dashes
    return [...flavours]
        .sort((a, b) => order(a.code) - order(b.code) || (a.code < b.code ? -1 : 1))
        .map(f => ({ ...f, hidden: byCode.get(f.code)?.isHidden ?? false }))
}

/** Things to act on first, then by code */
export function sortRequirements(list: MaterialRequirement[]): MaterialRequirement[] {
    const rank = (m: MaterialRequirement) =>
        isBlocking(m) ? 0 : isShort(m) ? 1 : m.status === 'NO_CONVERSION' ? 2 : m.status === 'OK' ? 3 : 4
    return [...list].sort((a, b) => rank(a) - rank(b) || a.itemCode.localeCompare(b.itemCode))
}
