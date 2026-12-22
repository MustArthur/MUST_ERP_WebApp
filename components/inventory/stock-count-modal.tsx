'use client'

import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ClipboardCheck, Loader2 } from 'lucide-react'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { cn, formatNumber } from '@/lib/utils'
import { useInventoryStore } from '@/stores/inventory-store'

export interface StockCountRow {
    itemId: string
    itemCode: string
    itemName: string
    warehouseId: string
    warehouseName: string
    uom: string
    currentQty: number
}

interface StockCountModalProps {
    isOpen: boolean
    onClose: () => void
    title: string
    rows: StockCountRow[]
    /** When given, the user must pick one warehouse first; only that warehouse's rows are shown. */
    warehouses?: { id: string; name: string }[]
}

const rowKey = (r: StockCountRow) => `${r.itemId}:${r.warehouseId}`

export function StockCountModal({ isOpen, onClose, title, rows: allRows, warehouses }: StockCountModalProps) {
    const setStockCounts = useInventoryStore(s => s.setStockCounts)
    // Counted quantity typed by the user, as a string so empty = "not counted"
    const [counted, setCounted] = useState<Record<string, string>>({})
    const [reason, setReason] = useState('')
    const [isSaving, setIsSaving] = useState(false)
    const [warehouseId, setWarehouseId] = useState('')
    const needsWarehouse = !!warehouses
    const rows = useMemo(
        () => (needsWarehouse ? allRows.filter(r => r.warehouseId === warehouseId) : allRows),
        [allRows, needsWarehouse, warehouseId]
    )

    useEffect(() => {
        if (isOpen) {
            setCounted({})
            setReason('')
            setWarehouseId('')
        }
    }, [isOpen])

    // Rows the user filled in and that differ from the system quantity
    const changes = useMemo(() => {
        return rows
            .map(r => {
                const raw = counted[rowKey(r)]
                if (raw === undefined || raw.trim() === '') return null
                const qty = Number(raw)
                if (!Number.isFinite(qty)) return { row: r, qty, delta: 0, invalid: true }
                return { row: r, qty, delta: qty - r.currentQty, invalid: qty < 0 }
            })
            .filter((c): c is { row: StockCountRow; qty: number; delta: number; invalid: boolean } => c !== null)
    }, [rows, counted])

    const hasInvalid = changes.some(c => c.invalid)
    const effective = changes.filter(c => !c.invalid && Math.abs(c.delta) > 1e-9)
    const canSave = !hasInvalid && effective.length > 0 && reason.trim().length > 0 && !isSaving

    const handleSave = async () => {
        if (!canSave) return
        setIsSaving(true)
        try {
            await setStockCounts(
                effective.map(c => ({
                    itemId: c.row.itemId,
                    warehouseId: c.row.warehouseId,
                    countedQty: c.qty,
                })),
                reason.trim()
            )
            toast.success(`ตั้งยอดจริงสำเร็จ ${effective.length} รายการ`)
            onClose()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'ตั้งยอดจริงไม่สำเร็จ')
        } finally {
            setIsSaving(false)
        }
    }

    return (
        <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !isSaving) onClose() }}>
            <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <ClipboardCheck className="w-5 h-5 text-blue-600" />
                        {title}
                    </DialogTitle>
                    <DialogDescription>
                        กรอกยอดที่นับได้จริงหน้างาน ระบบจะปรับยอดคงเหลือให้ตรงและบันทึกประวัติไว้ในรายการเคลื่อนไหว
                        (เว้นว่างไว้ = ไม่แก้ไข)
                    </DialogDescription>
                </DialogHeader>

                {needsWarehouse && (
                    <div className="space-y-2">
                        <Label>คลังสินค้า (เลือกก่อนระบุยอด)</Label>
                        <Select value={warehouseId} onValueChange={setWarehouseId}>
                            <SelectTrigger>
                                <SelectValue placeholder="เลือกคลังสินค้า" />
                            </SelectTrigger>
                            <SelectContent>
                                {warehouses!.map(w => (
                                    <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                )}

                <div className="rounded-md border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>สินค้า</TableHead>
                                {!needsWarehouse && <TableHead>คลัง</TableHead>}
                                <TableHead className="text-right">ยอดในระบบ</TableHead>
                                <TableHead className="w-[150px]">ยอดนับจริง</TableHead>
                                <TableHead className="text-right">ส่วนต่าง</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {rows.length === 0 && (
                                <TableRow>
                                    <TableCell colSpan={5} className="text-center text-gray-500 py-6">
                                        {needsWarehouse && !warehouseId ? 'เลือกคลังสินค้าก่อนระบุยอด' : 'ไม่มีรายการให้ตั้งยอด'}
                                    </TableCell>
                                </TableRow>
                            )}
                            {rows.map(r => {
                                const key = rowKey(r)
                                const change = changes.find(c => rowKey(c.row) === key)
                                const delta = change && !change.invalid ? change.delta : null
                                return (
                                    <TableRow key={key} className={cn(delta !== null && Math.abs(delta) > 1e-9 && 'bg-amber-50')}>
                                        <TableCell>
                                            <div className="font-medium text-gray-900">{r.itemCode}</div>
                                            <div className="text-xs text-gray-500">{r.itemName}</div>
                                        </TableCell>
                                        {!needsWarehouse && <TableCell className="text-gray-700">{r.warehouseName}</TableCell>}
                                        <TableCell className="text-right">
                                            {formatNumber(r.currentQty)} {r.uom}
                                        </TableCell>
                                        <TableCell>
                                            <Input
                                                type="number"
                                                inputMode="decimal"
                                                min={0}
                                                step="any"
                                                placeholder={String(r.currentQty)}
                                                value={counted[key] ?? ''}
                                                onChange={(e) => setCounted(prev => ({ ...prev, [key]: e.target.value }))}
                                                className={cn(change?.invalid && 'border-red-500')}
                                                aria-label={`ยอดนับจริง ${r.itemCode}`}
                                            />
                                        </TableCell>
                                        <TableCell
                                            className={cn(
                                                'text-right font-medium',
                                                delta !== null && delta > 0 && 'text-emerald-600',
                                                delta !== null && delta < 0 && 'text-red-600'
                                            )}
                                        >
                                            {delta === null
                                                ? '-'
                                                : `${delta > 0 ? '+' : ''}${formatNumber(delta)}`}
                                        </TableCell>
                                    </TableRow>
                                )
                            })}
                        </TableBody>
                    </Table>
                </div>

                <div className="space-y-2">
                    <Label htmlFor="stock-count-reason">เหตุผล / อ้างอิง (จำเป็น)</Label>
                    <Textarea
                        id="stock-count-reason"
                        placeholder="เช่น นับสต็อกจริงหน้างานวันที่ 22 ธ.ค. เนื่องจากข้อมูลรับเข้าช่วงทดลองไม่ครบ"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        rows={2}
                    />
                </div>

                {hasInvalid && (
                    <p className="text-sm text-red-600">ยอดนับจริงต้องเป็นตัวเลขและไม่ติดลบ</p>
                )}

                <DialogFooter className="items-center gap-2">
                    <span className="text-sm text-gray-500 mr-auto">
                        จะปรับ {effective.length} รายการ
                    </span>
                    <Button variant="outline" onClick={onClose} disabled={isSaving}>
                        ยกเลิก
                    </Button>
                    <Button onClick={handleSave} disabled={!canSave}>
                        {isSaving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                        บันทึกยอดจริง
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
