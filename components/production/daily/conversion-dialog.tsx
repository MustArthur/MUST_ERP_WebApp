'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SearchableSelect } from '@/components/ui/searchable-select'
import { getMaterialConversions, saveMaterialConversion } from '@/lib/api/daily-production'
import { ConversionSourceItem, MaterialConversion } from '@/types/daily-production'

interface Row extends MaterialConversion {
    source: string
    ratio: string // source stock units per 1 unit of the semi-product (what is saved)
    yieldQty: string // the same rate the other way round: semi-product units per 1 source unit
}

// material_conversions.source_qty_per_unit is NUMERIC(18,6)
const roundRatio = (n: number) => Math.round(n * 1e6) / 1e6

const inverse = (value: string, round: (n: number) => number) => {
    const n = Number(value)
    const result = n > 0 ? round(1 / n) : 0
    return result > 0 ? String(result) : ''
}
const ratioFromYield = (value: string) => inverse(value, roundRatio)
// 2 decimals hide the rounding of the saved rate (0.008658 -> 115.5, not 115.5001)
const yieldFromRatio = (value: string) => inverse(value, n => Math.round(n * 100) / 100)

export function ConversionDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
    const [rows, setRows] = useState<Row[] | null>(null)
    const [sources, setSources] = useState<ConversionSourceItem[]>([])
    const [error, setError] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)

    useEffect(() => {
        let ignore = false
        getMaterialConversions()
            .then(({ conversions, sources }) => {
                if (ignore) return
                setSources(sources)
                setRows(conversions.map(c => {
                    const ratio = c.sourceQtyPerUnit === null ? '' : String(c.sourceQtyPerUnit)
                    return { ...c, source: c.sourceItemId ?? '', ratio, yieldQty: yieldFromRatio(ratio) }
                }))
            })
            .catch(e => !ignore && setError(e instanceof Error ? e.message : 'โหลดอัตราแปลงไม่สำเร็จ'))
        return () => {
            ignore = true
        }
    }, [])

    const update = (itemId: string, patch: Partial<Row>) =>
        setRows(list => list?.map(r => (r.itemId === itemId ? { ...r, ...patch } : r)) ?? null)

    const changed = (rows ?? []).filter(
        r => r.source !== (r.sourceItemId ?? '') || r.ratio !== (r.sourceQtyPerUnit === null ? '' : String(r.sourceQtyPerUnit))
    )
    const invalid = changed.filter(r => !r.source || !(roundRatio(Number(r.ratio)) > 0))

    const handleSave = async () => {
        setSaving(true)
        try {
            for (const r of changed) await saveMaterialConversion(r.itemId, r.source, roundRatio(Number(r.ratio)))
            toast.success('บันทึกอัตราแปลงแล้ว')
            onSaved()
            onClose()
        } catch (e) {
            toast.error(e instanceof Error ? e.message : 'บันทึกอัตราแปลงไม่สำเร็จ')
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open onOpenChange={open => !open && !saving && onClose()}>
            <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>อัตราแปลงเป็นวัตถุดิบ</DialogTitle>
                    <DialogDescription>
                        ของที่เตรียมเองไม่มีสต็อก ระบบจะตัดวัตถุดิบต้นทางตามอัตรานี้แทน กรอกช่องใดช่องหนึ่ง อีกช่องคำนวณให้
                    </DialogDescription>
                </DialogHeader>

                {error && <p className="text-sm text-red-600">{error}</p>}
                {!rows && !error && <p className="py-6 text-center text-sm text-gray-500">กำลังโหลด...</p>}
                <div className="divide-y">
                    {rows?.map(r => {
                        const sourceUom = sources.find(s => s.id === r.source)?.uomCode ?? ''
                        return (
                            <div key={r.itemId} className="space-y-2 py-4">
                                <p className="font-medium text-gray-900">
                                    {r.itemName} <span className="text-xs font-normal text-gray-500">{r.itemCode}</span>
                                </p>
                                <SearchableSelect
                                    options={sources.map(s => ({ value: s.id, label: `${s.code} - ${s.name}`, description: s.uomCode }))}
                                    value={r.source}
                                    onValueChange={v => update(r.itemId, { source: v })}
                                    placeholder="เลือกวัตถุดิบ"
                                    searchPlaceholder="พิมพ์รหัสหรือชื่อ..."
                                    emptyMessage="ไม่พบวัตถุดิบ"
                                />
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
                                    <div className="flex items-center gap-2 whitespace-nowrap">
                                        <span>1 {r.uomCode} ใช้</span>
                                        <Input
                                            type="number"
                                            inputMode="decimal"
                                            min="0"
                                            step="any"
                                            aria-label={`จำนวนวัตถุดิบต่อ 1 ${r.uomCode} ของ ${r.itemName}`}
                                            value={r.ratio}
                                            onChange={e => update(r.itemId, { ratio: e.target.value, yieldQty: yieldFromRatio(e.target.value) })}
                                            className="w-28"
                                        />
                                        <span>{sourceUom}</span>
                                    </div>
                                    <div className="flex items-center gap-2 whitespace-nowrap">
                                        <span className="text-gray-500">หรือ</span>
                                        <span>1 {sourceUom || 'หน่วยวัตถุดิบ'} ทำได้</span>
                                        <Input
                                            type="number"
                                            inputMode="decimal"
                                            min="0"
                                            step="any"
                                            aria-label={`จำนวน ${r.itemName} ที่ทำได้ต่อวัตถุดิบ 1 หน่วย`}
                                            value={r.yieldQty}
                                            onChange={e => update(r.itemId, { yieldQty: e.target.value, ratio: ratioFromYield(e.target.value) })}
                                            className="w-28"
                                        />
                                        <span>{r.uomCode}</span>
                                    </div>
                                </div>
                            </div>
                        )
                    })}
                </div>

                {invalid.length > 0 && (
                    <p className="text-sm text-red-600">
                        กรุณาเลือกวัตถุดิบและกรอกจำนวนมากกว่า 0 (ทศนิยมได้): {invalid.map(r => r.itemName).join(', ')}
                    </p>
                )}
                <DialogFooter className="gap-2">
                    <Button variant="outline" onClick={onClose} disabled={saving}>ปิด</Button>
                    <Button onClick={handleSave} disabled={saving || changed.length === 0 || invalid.length > 0}>
                        {saving ? 'กำลังบันทึก...' : 'บันทึก'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
