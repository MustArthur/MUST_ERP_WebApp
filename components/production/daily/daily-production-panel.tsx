'use client'

import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Copy, ListOrdered, Minus, Plus, Save, Settings2 } from 'lucide-react'
import { toast } from 'sonner'
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
    AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { addDays, arrangeFlavours, bangkokToday, formatThaiDate, isBlocking, isShort, MAX_BACKDATE_DAYS } from '@/lib/daily-production'
import { getFlavourPrefs } from '@/lib/api/daily-production'
import { selectActiveRecipes } from '@/lib/production-planning'
import { cn } from '@/lib/utils'
import { openLines, useDailyProductionStore } from '@/stores/daily-production-store'
import { useRecipeStore } from '@/stores/recipe-store'
import { DailyProduction, FlavourPref } from '@/types/daily-production'
import { ArrangeFlavoursDialog } from './arrange-flavours-dialog'
import { ConfirmProductionDialog } from './confirm-production-dialog'
import { ConversionDialog } from './conversion-dialog'
import { MaterialTable } from './material-table'

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback)

export function DailyProductionPanel({ canEdit }: { canEdit: boolean }) {
    const { recipes, fetchRecipes, isLoading: recipesLoading } = useRecipeStore()
    const {
        date, runs, pendingDates, edits, requirements, isLoading, isSaving, error, requirementsError,
        load, setBatches, savePlan, copyPreviousPlan, refreshRequirements, cancel,
    } = useDailyProductionStore()

    const [onlyPlanned, setOnlyPlanned] = useState(false)
    const [confirming, setConfirming] = useState<DailyProduction | null>(null)
    const [cancelling, setCancelling] = useState<DailyProduction | null>(null)
    const [isCancelling, setIsCancelling] = useState(false)
    const [showConversions, setShowConversions] = useState(false)

    const [prefs, setPrefs] = useState<FlavourPref[]>([])
    const [showArrange, setShowArrange] = useState(false)

    const today = bangkokToday()
    const isDirty = Object.keys(edits).length > 0
    const isEditableDate = date >= addDays(today, -MAX_BACKDATE_DAYS)
    const editable = canEdit && isEditableDate && !error

    useEffect(() => {
        void load()
        void fetchRecipes()
        getFlavourPrefs()
            .then(setPrefs)
            .catch(e => toast.error(errorText(e, 'โหลดรายการสูตรไม่สำเร็จ')))
    }, [load, fetchRecipes])

    useEffect(() => {
        if (isLoading || error) return
        const timer = setTimeout(() => void refreshRequirements(), 400)
        return () => clearTimeout(timer)
    }, [runs, edits, isLoading, error, refreshRequirements])

    useEffect(() => {
        if (!isDirty) return
        const warn = (e: BeforeUnloadEvent) => e.preventDefault()
        window.addEventListener('beforeunload', warn)
        return () => window.removeEventListener('beforeunload', warn)
    }, [isDirty])

    // Active flavours, plus any planned one whose recipe is no longer active
    const flavours = useMemo(() => {
        const list = selectActiveRecipes(recipes).map(r => ({ code: r.code, name: r.name }))
        for (const run of runs) {
            if (!list.some(f => f.code === run.recipeCode)) list.push({ code: run.recipeCode, name: run.recipeCode })
        }
        return arrangeFlavours(list, prefs)
    }, [recipes, runs, prefs])

    const runByCode = useMemo(() => new Map(runs.map(r => [r.recipeCode, r])), [runs])
    const batchesOf = (code: string) => edits[code] ?? runByCode.get(code)?.plannedBatches ?? 0
    const nameOf = (code: string) => flavours.find(f => f.code === code)?.name ?? code

    // A hidden flavour still shows on a day that already has it planned or produced
    const visible = flavours.filter(f => !f.hidden || runByCode.has(f.code) || f.code in edits)
    const rows = onlyPlanned ? visible.filter(f => batchesOf(f.code) > 0) : visible
    const hiddenCount = flavours.length - visible.length
    const waiting = openLines(runs, edits)
    const done = runs.filter(r => r.status === 'DONE')
    const problems = requirements.filter(m => isShort(m) || isBlocking(m)).length

    const save = async (): Promise<boolean> => {
        try {
            await savePlan()
            return true
        } catch (e) {
            toast.error(errorText(e, 'บันทึกแผนไม่สำเร็จ'))
            return false
        }
    }

    const changeDate = async (next: string) => {
        if (!next || next === date) return
        if (isDirty && !(await save())) return
        void load(next)
    }

    const handleCopy = async () => {
        try {
            const count = await copyPreviousPlan(flavours.map(f => f.code))
            if (count) toast.success(`คัดลอกมา ${count} รส ตรวจแล้วกดบันทึกแผน`)
            else toast.info('ไม่มีแผนก่อนหน้าให้คัดลอก')
        } catch (e) {
            toast.error(errorText(e, 'คัดลอกแผนไม่สำเร็จ'))
        }
    }

    const handleConfirm = async (code: string) => {
        if (isDirty && !(await save())) return
        const run = useDailyProductionStore.getState().runs.find(r => r.recipeCode === code && r.status === 'PLANNED')
        if (run) setConfirming(run)
    }

    const handleCancel = async () => {
        if (!cancelling) return
        setIsCancelling(true)
        try {
            await cancel(cancelling.id)
            toast.success('คืนสต็อกแล้ว แก้จำนวนและยืนยันใหม่ได้')
            setCancelling(null)
        } catch (e) {
            toast.error(errorText(e, 'ยกเลิกไม่สำเร็จ'))
        } finally {
            setIsCancelling(false)
        }
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-white p-3 shadow-sm">
                <Button variant="outline" size="icon" aria-label="วันก่อนหน้า" disabled={!date || isSaving} onClick={() => changeDate(addDays(date, -1))}>
                    <ChevronLeft className="h-4 w-4" />
                </Button>
                <Input type="date" aria-label="วันที่ผลิต" value={date} disabled={isSaving} onChange={e => changeDate(e.target.value)} className="w-40" />
                <Button variant="outline" size="icon" aria-label="วันถัดไป" disabled={!date || isSaving} onClick={() => changeDate(addDays(date, 1))}>
                    <ChevronRight className="h-4 w-4" />
                </Button>
                {date !== today && <Button variant="ghost" disabled={isSaving} onClick={() => changeDate(today)}>วันนี้</Button>}
                {canEdit && (
                    <div className="flex flex-wrap gap-2 sm:ml-auto">
                        <Button variant="outline" onClick={() => setShowConversions(true)}>
                            <Settings2 className="mr-2 h-4 w-4" />อัตราแปลง
                        </Button>
                        <Button variant="outline" onClick={handleCopy} disabled={!editable || isLoading}>
                            <Copy className="mr-2 h-4 w-4" />คัดลอกแผนวันก่อน
                        </Button>
                    </div>
                )}
            </div>

            {pendingDates.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                    <span>ยังไม่ได้ยืนยันการผลิตของวันที่</span>
                    {pendingDates.map(d => (
                        <button key={d} type="button" className="font-medium underline underline-offset-2" onClick={() => changeDate(d)}>
                            {formatThaiDate(d)}
                        </button>
                    ))}
                </div>
            )}

            {error ? (
                <div className="rounded-xl border bg-white p-10 text-center shadow-sm">
                    <p className="text-red-600">{error}</p>
                    <Button variant="outline" className="mt-4" onClick={() => load()}>ลองใหม่</Button>
                </div>
            ) : (
                <div className="grid items-start gap-4 lg:grid-cols-2">
                    <section className="rounded-xl border bg-white shadow-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
                            <div>
                                <h2 className="font-semibold text-gray-900">แผนการผลิต</h2>
                                <p className="text-sm text-gray-500">
                                    รอผลิต {waiting.reduce((s, l) => s + l.batches, 0)} Batch · ผลิตแล้ว {done.reduce((s, r) => s + (r.actualBatches ?? 0), 0)} Batch
                                </p>
                                {problems > 0 && (
                                    <a href="#daily-materials" className="text-sm font-medium text-red-700 underline underline-offset-2 lg:hidden">
                                        วัตถุดิบต้องจัดการ {problems} รายการ
                                    </a>
                                )}
                            </div>
                            <div className="flex gap-2">
                                {canEdit && (
                                    <Button variant="outline" size="sm" disabled={recipesLoading && recipes.length === 0} onClick={() => setShowArrange(true)}>
                                        <ListOrdered className="mr-2 h-4 w-4" />จัดรายการสูตร
                                    </Button>
                                )}
                                <Button variant={onlyPlanned ? 'default' : 'outline'} size="sm" aria-pressed={onlyPlanned} onClick={() => setOnlyPlanned(v => !v)}>
                                    เฉพาะในแผน
                                </Button>
                            </div>
                        </div>

                        {(isLoading && runs.length === 0) || (recipesLoading && recipes.length === 0) ? (
                            <p className="p-10 text-center text-sm text-gray-500">กำลังโหลด...</p>
                        ) : rows.length === 0 ? (
                            <p className="p-10 text-center text-sm text-gray-500">
                                {onlyPlanned ? 'ยังไม่มีรสในแผนของวันนี้' : hiddenCount ? 'ซ่อนสูตรไว้ทั้งหมด กด “จัดรายการสูตร” เพื่อเลือก' : 'ยังไม่มีสูตรที่ใช้งานอยู่'}
                            </p>
                        ) : (
                            <ul className="divide-y divide-gray-100">
                                {rows.map(({ code, name }) => {
                                    const run = runByCode.get(code)
                                    const batches = batchesOf(code)
                                    if (run?.status === 'DONE') {
                                        return (
                                            <li key={code} className="flex flex-wrap items-center gap-3 bg-green-50/60 px-4 py-3">
                                                <div className="min-w-[140px] flex-1">
                                                    <p className="font-medium text-gray-900">{name}</p>
                                                    <p className="text-xs text-gray-500">{code}{run.note && ` · ${run.note}`}</p>
                                                </div>
                                                <p className="flex items-center gap-1 text-sm font-medium text-green-800">
                                                    <Check className="h-4 w-4" />
                                                    ผลิตแล้ว {run.actualBatches} Batch
                                                    {run.actualBatches !== run.plannedBatches && ` (แผน ${run.plannedBatches})`}
                                                </p>
                                                {editable && (
                                                    <Button variant="ghost" size="sm" onClick={() => setCancelling(run)}>ยกเลิก</Button>
                                                )}
                                            </li>
                                        )
                                    }
                                    return (
                                        <li key={code} className={cn('flex flex-wrap items-center gap-3 px-4 py-3', batches > 0 && 'bg-primary/5')}>
                                            <div className="min-w-[140px] flex-1">
                                                <p className="font-medium text-gray-900">{name}</p>
                                                <p className="text-xs text-gray-500">{code}</p>
                                            </div>
                                            {editable ? (
                                                <div className="flex items-center gap-1">
                                                    <Button variant="outline" size="icon" className="h-11 w-11" aria-label={`ลด ${name}`} disabled={batches <= 0} onClick={() => setBatches(code, Math.max(0, batches - 1))}>
                                                        <Minus className="h-4 w-4" />
                                                    </Button>
                                                    <Input
                                                        type="number"
                                                        inputMode="decimal"
                                                        min="0"
                                                        step="any"
                                                        aria-label={`จำนวน Batch ${name}`}
                                                        placeholder="0"
                                                        value={batches || ''}
                                                        onChange={e => setBatches(code, Math.max(0, Number(e.target.value) || 0))}
                                                        className="h-11 w-16 text-center text-lg font-semibold"
                                                    />
                                                    <Button variant="outline" size="icon" className="h-11 w-11" aria-label={`เพิ่ม ${name}`} onClick={() => setBatches(code, batches + 1)}>
                                                        <Plus className="h-4 w-4" />
                                                    </Button>
                                                </div>
                                            ) : (
                                                <p className="text-sm text-gray-700">{batches > 0 ? `แผน ${batches} Batch` : '—'}</p>
                                            )}
                                            {editable && batches > 0 && date <= today && (
                                                <Button className="h-11 w-full sm:w-auto" disabled={isSaving} onClick={() => handleConfirm(code)}>
                                                    ผลิตแล้ว
                                                </Button>
                                            )}
                                        </li>
                                    )
                                })}
                            </ul>
                        )}

                        {hiddenCount > 0 && !onlyPlanned && (
                            <p className="border-t px-4 py-2 text-xs text-gray-500">ซ่อนอยู่ {hiddenCount} รส</p>
                        )}

                        {isDirty && (
                            <div className="sticky bottom-0 flex items-center justify-between gap-3 rounded-b-xl border-t bg-white px-4 py-3">
                                <span className="text-sm text-amber-700">มีการแก้ไขที่ยังไม่บันทึก</span>
                                <Button
                                    disabled={isSaving || !editable}
                                    onClick={async () => { if (await save()) toast.success('บันทึกแผนแล้ว') }}
                                >
                                    <Save className="mr-2 h-4 w-4" />
                                    {isSaving ? 'กำลังบันทึก...' : 'บันทึกแผน'}
                                </Button>
                            </div>
                        )}
                    </section>

                    <section id="daily-materials" className="scroll-mt-24 rounded-xl border bg-white shadow-sm lg:sticky lg:top-24">
                        <div className="border-b px-4 py-3">
                            <h2 className="font-semibold text-gray-900">วัตถุดิบสำหรับแผนที่รอผลิต</h2>
                            {requirements.length > 0 && (
                                <p className={cn('text-sm', problems ? 'text-red-700' : 'text-green-700')}>
                                    {problems ? `ต้องจัดการ ${problems} รายการ` : 'วัตถุดิบที่ติดตามสต็อกมีพอ'}
                                </p>
                            )}
                        </div>
                        {requirementsError ? (
                            <p className="p-8 text-center text-sm text-red-600">{requirementsError}</p>
                        ) : requirements.length === 0 ? (
                            <p className="p-8 text-center text-sm text-gray-500">
                                {waiting.length ? 'กำลังคำนวณ...' : 'ใส่จำนวน Batch เพื่อดูว่าวัตถุดิบพอหรือไม่'}
                            </p>
                        ) : (
                            <div className="lg:max-h-[70vh] lg:overflow-y-auto">
                                <MaterialTable requirements={requirements} />
                            </div>
                        )}
                    </section>
                </div>
            )}

            {confirming && (
                <ConfirmProductionDialog
                    key={confirming.id}
                    run={confirming}
                    recipeName={nameOf(confirming.recipeCode)}
                    onClose={() => setConfirming(null)}
                />
            )}
            {showArrange && (
                <ArrangeFlavoursDialog
                    items={flavours}
                    onClose={() => setShowArrange(false)}
                    onSaved={setPrefs}
                />
            )}
            {showConversions && (
                <ConversionDialog onClose={() => setShowConversions(false)} onSaved={() => void refreshRequirements()} />
            )}
            <AlertDialog open={cancelling !== null} onOpenChange={open => !open && !isCancelling && setCancelling(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>ยกเลิกการผลิต {cancelling && nameOf(cancelling.recipeCode)}?</AlertDialogTitle>
                        <AlertDialogDescription>
                            ระบบจะคืนวัตถุดิบที่ตัดไปทั้งหมดของ {cancelling?.actualBatches} Batch และเปิดแผนให้ยืนยันใหม่
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={isCancelling}>ไม่ยกเลิก</AlertDialogCancel>
                        <AlertDialogAction disabled={isCancelling} onClick={e => { e.preventDefault(); void handleCancel() }}>
                            {isCancelling ? 'กำลังคืนสต็อก...' : 'ยกเลิกและคืนสต็อก'}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    )
}
