'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getMaterialRequirements } from '@/lib/api/daily-production'
import { formatThaiDate, isBlocking, isShort } from '@/lib/daily-production'
import { useDailyProductionStore } from '@/stores/daily-production-store'
import { DailyProduction, MaterialRequirement } from '@/types/daily-production'
import { MaterialTable } from './material-table'

interface Props {
    run: DailyProduction
    recipeName: string
    onClose: () => void
}

export function ConfirmProductionDialog({ run, recipeName, onClose }: Props) {
    const confirm = useDailyProductionStore(s => s.confirm)
    const [batches, setBatches] = useState(String(run.plannedBatches))
    const [note, setNote] = useState('')
    const [acceptShortage, setAcceptShortage] = useState(false)
    const [submitting, setSubmitting] = useState(false)
    const [attempt, setAttempt] = useState(0)
    // `batches` records which input the result belongs to, so a stale one is never confirmed
    const [result, setResult] = useState<{ batches: number; list: MaterialRequirement[] } | null>(null)
    const [error, setError] = useState<string | null>(null)

    const actual = Number(batches)
    const isValid = Number.isFinite(actual) && actual > 0

    useEffect(() => {
        if (!isValid) return
        let ignore = false
        setError(null)
        const timer = setTimeout(async () => {
            try {
                const list = await getMaterialRequirements([{ recipeCode: run.recipeCode, batches: actual }])
                if (!ignore) setResult({ batches: actual, list })
            } catch (e) {
                if (!ignore) setError(e instanceof Error ? e.message : 'คำนวณวัตถุดิบไม่สำเร็จ')
            }
        }, 300)
        return () => {
            ignore = true
            clearTimeout(timer)
        }
    }, [actual, isValid, run.recipeCode, attempt])

    const ready = isValid && result?.batches === actual && !error
    const list = ready ? result.list : []
    const shortCount = list.filter(isShort).length
    const blocked = list.some(isBlocking)
    const counted = list
        .map(m => m.lastCountDate)
        .filter((d): d is string => d !== null && d >= run.productionDate)
        .sort()
        .pop()

    const handleSubmit = async () => {
        setSubmitting(true)
        try {
            await confirm({
                id: run.id,
                actualBatches: actual,
                allowNegative: shortCount > 0 && acceptShortage,
                note: note.trim(),
            })
            toast.success(`ตัดสต็อก ${recipeName} ${actual} Batch แล้ว`)
            onClose()
        } catch (e) {
            toast.error(e instanceof Error ? e.message : 'ยืนยันการผลิตไม่สำเร็จ')
            // Stock may have moved since the preview
            setResult(null)
            setAcceptShortage(false)
            setAttempt(n => n + 1)
        } finally {
            setSubmitting(false)
        }
    }

    return (
        <Dialog open onOpenChange={open => !open && !submitting && onClose()}>
            <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>ยืนยันผลิตแล้ว: {recipeName}</DialogTitle>
                    <DialogDescription>
                        วันที่ {formatThaiDate(run.productionDate)} · แผน {run.plannedBatches} Batch
                    </DialogDescription>
                </DialogHeader>

                <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                        <Label htmlFor="actual-batches">จำนวน Batch ที่ผลิตจริง</Label>
                        <Input
                            id="actual-batches"
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            value={batches}
                            onChange={e => {
                                setBatches(e.target.value)
                                setAcceptShortage(false)
                            }}
                            className="h-12 text-lg"
                        />
                        {!isValid && <p className="text-sm text-red-600">กรุณากรอกจำนวนมากกว่า 0</p>}
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="production-note">หมายเหตุ (ถ้ามี)</Label>
                        <Input id="production-note" value={note} onChange={e => setNote(e.target.value)} className="h-12" />
                    </div>
                </div>

                {counted && (
                    <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
                        มีวัตถุดิบที่นับสต็อกล่าสุดวันที่ {formatThaiDate(counted)} ถ้านับหลังผลิตรสนี้ ยอดจะถูกตัดซ้ำ
                    </p>
                )}

                {error ? (
                    <p className="text-sm text-red-600">{error}</p>
                ) : ready ? (
                    <div className="rounded-lg border">
                        <MaterialTable requirements={list} />
                    </div>
                ) : isValid ? (
                    <p className="py-6 text-center text-sm text-gray-500">กำลังคำนวณวัตถุดิบ...</p>
                ) : null}

                {blocked && (
                    <p className="text-sm text-red-700">ยังยืนยันไม่ได้ ต้องตั้งค่าวัตถุดิบที่ทำเครื่องหมายไว้ก่อน</p>
                )}
                {!blocked && shortCount > 0 && (
                    <div className="flex items-start gap-3 rounded-md border border-red-200 bg-red-50 p-3">
                        <Checkbox
                            id="accept-shortage"
                            className="mt-0.5"
                            checked={acceptShortage}
                            onCheckedChange={v => setAcceptShortage(v === true)}
                        />
                        <Label htmlFor="accept-shortage" className="leading-relaxed text-red-800">
                            วัตถุดิบ {shortCount} รายการไม่พอในระบบ ยืนยันตัดต่อโดยให้ยอดติดลบ แล้วจะไปนับสต็อกจริง
                        </Label>
                    </div>
                )}

                <DialogFooter className="gap-2">
                    <Button variant="outline" onClick={onClose} disabled={submitting}>ปิด</Button>
                    <Button
                        onClick={handleSubmit}
                        disabled={!ready || list.length === 0 || blocked || submitting || (shortCount > 0 && !acceptShortage)}
                    >
                        {submitting ? 'กำลังตัดสต็อก...' : 'ยืนยันและตัดสต็อก'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
