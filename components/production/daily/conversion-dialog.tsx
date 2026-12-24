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
    ratio: string
}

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
                setRows(conversions.map(c => ({
                    ...c,
                    source: c.sourceItemId ?? '',
                    ratio: c.sourceQtyPerUnit === null ? '' : String(c.sourceQtyPerUnit),
                })))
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
    const invalid = changed.some(r => !r.source || !(Number(r.ratio) > 0))

    const handleSave = async () => {
        setSaving(true)
        try {
            for (const r of changed) await saveMaterialConversion(r.itemId, r.source, Number(r.ratio))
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
                        ของที่เตรียมเองไม่มีสต็อก ระบบจะตัดวัตถุดิบต้นทางตามอัตรานี้แทน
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
                                <div className="flex flex-wrap items-center gap-2 text-sm">
                                    <span>1 {r.uomCode} ใช้</span>
                                    <Input
                                        type="number"
                                        inputMode="decimal"
                                        min="0"
                                        step="any"
                                        aria-label={`จำนวนวัตถุดิบต่อ 1 ${r.uomCode} ของ ${r.itemName}`}
                                        value={r.ratio}
                                        onChange={e => update(r.itemId, { ratio: e.target.value })}
                                        className="w-28"
                                    />
                                    <span>{sourceUom}</span>
                                    <div className="min-w-[220px] flex-1">
                                        <SearchableSelect
                                            options={sources.map(s => ({ value: s.id, label: `${s.code} - ${s.name}`, description: s.uomCode }))}
                                            value={r.source}
                                            onValueChange={v => update(r.itemId, { source: v })}
                                            placeholder="เลือกวัตถุดิบ"
                                            searchPlaceholder="พิมพ์รหัสหรือชื่อ..."
                                            emptyMessage="ไม่พบวัตถุดิบ"
                                        />
                                    </div>
                                </div>
                            </div>
                        )
                    })}
                </div>

                {invalid && <p className="text-sm text-red-600">กรุณาเลือกวัตถุดิบและกรอกจำนวนมากกว่า 0</p>}
                <DialogFooter className="gap-2">
                    <Button variant="outline" onClick={onClose} disabled={saving}>ปิด</Button>
                    <Button onClick={handleSave} disabled={saving || changed.length === 0 || invalid}>
                        {saving ? 'กำลังบันทึก...' : 'บันทึก'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
