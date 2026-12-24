'use client'

import { useCallback, useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { getDailyStockSummary } from '@/lib/api/daily-production'
import { bangkokToday, formatQty } from '@/lib/daily-production'
import { cn } from '@/lib/utils'
import { DailyStockRow } from '@/types/daily-production'

const moved = (r: DailyStockRow) => r.received !== 0 || r.used !== 0 || r.adjusted !== 0

export function DailyStockSummary() {
    const [date, setDate] = useState(bangkokToday)
    const [rows, setRows] = useState<DailyStockRow[] | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [search, setSearch] = useState('')
    const [onlyMoved, setOnlyMoved] = useState(false)
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
        let ignore = false
        setRows(null)
        setError(null)
        getDailyStockSummary(date)
            .then(data => !ignore && setRows(data))
            .catch(e => !ignore && setError(e instanceof Error ? e.message : 'โหลดสรุปสต็อกไม่สำเร็จ'))
        return () => {
            ignore = true
        }
    }, [date, attempt])

    const matches = useCallback((r: DailyStockRow) => {
        const term = search.trim().toLowerCase()
        return (!onlyMoved || moved(r)) && (!term || `${r.itemCode} ${r.itemName}`.toLowerCase().includes(term))
    }, [search, onlyMoved])

    const visible = rows?.filter(matches) ?? []
    const signed = (n: number) => (n === 0 ? '—' : `${n > 0 ? '+' : ''}${formatQty(n)}`)

    return (
        <section className="rounded-xl border bg-white shadow-sm">
            <div className="flex flex-wrap items-center gap-3 border-b p-4">
                <Input
                    type="date"
                    aria-label="วันที่สรุปสต็อก"
                    value={date}
                    max={bangkokToday()}
                    onChange={e => e.target.value && setDate(e.target.value)}
                    className="w-40"
                />
                <div className="relative min-w-[180px] flex-1">
                    <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                    <Input
                        placeholder="ค้นหาวัตถุดิบ..."
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        className="pl-9"
                    />
                </div>
                <Button variant={onlyMoved ? 'default' : 'outline'} aria-pressed={onlyMoved} onClick={() => setOnlyMoved(v => !v)}>
                    เฉพาะที่เคลื่อนไหว
                </Button>
            </div>

            {error ? (
                <div className="p-8 text-center text-sm text-red-600">
                    <p>{error}</p>
                    <Button variant="outline" className="mt-3" onClick={() => setAttempt(n => n + 1)}>ลองใหม่</Button>
                </div>
            ) : !rows ? (
                <p className="p-8 text-center text-sm text-gray-500">กำลังโหลด...</p>
            ) : visible.length === 0 ? (
                <p className="p-8 text-center text-sm text-gray-500">ไม่มีรายการที่ตรงเงื่อนไข</p>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead className="border-b bg-gray-50 text-gray-600">
                            <tr>
                                <th className="px-3 py-2 text-left font-medium">วัตถุดิบ</th>
                                <th className="px-3 py-2 text-right font-medium">ยกมา</th>
                                <th className="px-3 py-2 text-right font-medium">รับเข้า</th>
                                <th className="px-3 py-2 text-right font-medium">ใช้ผลิต</th>
                                <th className="px-3 py-2 text-right font-medium">ปรับยอด/อื่นๆ</th>
                                <th className="px-3 py-2 text-right font-medium">คงเหลือ</th>
                                <th className="px-3 py-2 text-left font-medium">หน่วย</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {visible.map(r => (
                                <tr key={r.itemId} className={cn(r.closing < 0 && 'bg-red-50')}>
                                    <td className="px-3 py-2">
                                        <div className="font-medium text-gray-900">{r.itemName}</div>
                                        <div className="text-xs text-gray-500">{r.itemCode}</div>
                                    </td>
                                    <td className="px-3 py-2 text-right tabular-nums">{formatQty(r.opening)}</td>
                                    <td className="px-3 py-2 text-right tabular-nums">{signed(r.received)}</td>
                                    <td className="px-3 py-2 text-right tabular-nums">{signed(-r.used)}</td>
                                    <td className="px-3 py-2 text-right tabular-nums">{signed(r.adjusted)}</td>
                                    <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums">
                                        <span className={cn(r.closing < 0 && 'text-red-700')}>{formatQty(r.closing)}</span>
                                        {r.closing < 0 ? (
                                            <div className="text-xs font-normal text-red-700">ติดลบ ควรนับสต็อก</div>
                                        ) : r.minStock > 0 && r.closing < r.minStock ? (
                                            <div className="text-xs font-normal text-amber-700">ต่ำกว่า {formatQty(r.minStock)}</div>
                                        ) : null}
                                    </td>
                                    <td className="px-3 py-2 text-gray-500">{r.uomCode}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    )
}
