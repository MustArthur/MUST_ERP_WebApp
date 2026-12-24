import { create } from 'zustand'
import * as api from '@/lib/api/daily-production'
import { addDays, bangkokToday, MAX_BACKDATE_DAYS } from '@/lib/daily-production'
import { BatchLine, DailyProduction, MaterialRequirement } from '@/types/daily-production'

interface DailyProductionState {
    date: string
    runs: DailyProduction[]
    /** Earlier days with flavours still waiting to be confirmed */
    pendingDates: string[]
    /** Unsaved batch counts for the current date, keyed by recipe code */
    edits: Record<string, number>
    requirements: MaterialRequirement[]
    isLoading: boolean
    isSaving: boolean
    error: string | null
    requirementsError: string | null

    load: (date?: string) => Promise<void>
    setBatches: (recipeCode: string, batches: number) => void
    savePlan: () => Promise<void>
    copyPreviousPlan: (activeCodes: string[]) => Promise<number>
    refreshRequirements: () => Promise<void>
    confirm: (input: Parameters<typeof api.confirmDailyProduction>[0]) => Promise<void>
    cancel: (id: string) => Promise<void>
}

/** Planned batches not yet confirmed, unsaved edits included */
export function openLines(runs: DailyProduction[], edits: Record<string, number>): BatchLine[] {
    const lines = new Map<string, number>()
    for (const run of runs) if (run.status === 'PLANNED') lines.set(run.recipeCode, run.plannedBatches)
    for (const [code, batches] of Object.entries(edits)) lines.set(code, batches)
    return Array.from(lines, ([recipeCode, batches]) => ({ recipeCode, batches })).filter(l => l.batches > 0)
}

// Only the newest response may be shown when requests overlap
let loadSeq = 0
let requirementsSeq = 0

export const useDailyProductionStore = create<DailyProductionState>()((set, get) => ({
    date: '',
    runs: [],
    pendingDates: [],
    edits: {},
    requirements: [],
    isLoading: true,
    isSaving: false,
    error: null,
    requirementsError: null,

    load: async (nextDate) => {
        const date = nextDate || get().date || bangkokToday()
        const seq = ++loadSeq
        if (date !== get().date) set({ date, runs: [], edits: {}, requirements: [] })
        set({ isLoading: true, error: null })
        try {
            const today = bangkokToday()
            const [runs, recent] = await Promise.all([
                api.getDailyProductions(date, date),
                api.getDailyProductions(addDays(today, -MAX_BACKDATE_DAYS), addDays(today, -1)),
            ])
            if (seq !== loadSeq) return
            const pending = recent.filter(r => r.status === 'PLANNED' && r.productionDate !== date)
            set({
                runs,
                pendingDates: Array.from(new Set(pending.map(r => r.productionDate))).sort(),
                isLoading: false,
            })
        } catch (error) {
            if (seq !== loadSeq) return
            set({ isLoading: false, error: error instanceof Error ? error.message : 'โหลดแผนการผลิตไม่สำเร็จ' })
        }
    },

    setBatches: (recipeCode, batches) => {
        const saved = get().runs.find(r => r.recipeCode === recipeCode)?.plannedBatches ?? 0
        const edits = { ...get().edits }
        if (batches === saved) delete edits[recipeCode]
        else edits[recipeCode] = batches
        set({ edits })
    },

    savePlan: async () => {
        const { date, edits } = get()
        const lines = Object.entries(edits).map(([recipeCode, batches]) => ({ recipeCode, batches }))
        if (lines.length === 0) return
        set({ isSaving: true })
        try {
            await api.saveDailyPlan(date, lines)
            await get().load()
            // Keep anything typed while the requests were running
            set({
                edits: Object.fromEntries(
                    Object.entries(get().edits).filter(([code, batches]) => edits[code] !== batches)
                ),
            })
        } finally {
            set({ isSaving: false })
        }
    },

    copyPreviousPlan: async (activeCodes) => {
        const previous = await api.getPreviousPlan(get().date)
        const existing = new Set(get().runs.map(r => r.recipeCode))
        const copied = previous.filter(r => activeCodes.includes(r.recipeCode) && !existing.has(r.recipeCode))
        copied.forEach(r => get().setBatches(r.recipeCode, r.plannedBatches))
        return copied.length
    },

    refreshRequirements: async () => {
        const seq = ++requirementsSeq
        try {
            const requirements = await api.getMaterialRequirements(openLines(get().runs, get().edits))
            if (seq === requirementsSeq) set({ requirements, requirementsError: null })
        } catch (error) {
            if (seq !== requirementsSeq) return
            set({
                requirements: [],
                requirementsError: error instanceof Error ? error.message : 'คำนวณวัตถุดิบไม่สำเร็จ',
            })
        }
    },

    confirm: async (input) => {
        await api.confirmDailyProduction(input)
        await get().load()
    },

    cancel: async (id) => {
        await api.cancelDailyProduction(id)
        await get().load()
    },
}))
