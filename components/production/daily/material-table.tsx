'use client'

import Link from 'next/link'
import { cn } from '@/lib/utils'
import { formatQty, isBlocking, isShort, sortRequirements } from '@/lib/daily-production'
import { MaterialRequirement } from '@/types/daily-production'

function StatusText({ m }: { m: MaterialRequirement }) {
    if (isBlocking(m)) {
        return (
            <Link href={`/items/${m.itemId}`} className="font-medium text-red-700 underline underline-offset-2">
                {m.status === 'NO_FACTOR' ? 'ตั้งตัวแปลงหน่วย' : 'ตั้งคลังเริ่มต้น'}
            </Link>
        )
    }
    if (m.status === 'NO_CONVERSION') return <span className="text-amber-700">ยังไม่ตัด: ไม่มีอัตราแปลง</span>
    if (m.status === 'UNTRACKED') return <span className="text-gray-500">ไม่ติดตามสต็อก</span>
    if (isShort(m)) {
        return (
            <span className="font-semibold text-red-700">
                ขาด {formatQty((m.requiredQty ?? 0) - m.onHand)} {m.uomCode}
            </span>
        )
    }
    return <span className="text-green-700">พอ</span>
}

export function MaterialTable({ requirements }: { requirements: MaterialRequirement[] }) {
    return (
        <div className="overflow-x-auto">
            <table className="w-full text-sm">
                <thead className="border-b bg-gray-50 text-gray-600">
                    <tr>
                        <th className="px-3 py-2 text-left font-medium">วัตถุดิบ</th>
                        <th className="px-3 py-2 text-right font-medium">ต้องใช้</th>
                        <th className="px-3 py-2 text-right font-medium">คงเหลือ</th>
                        <th className="hidden px-3 py-2 text-right font-medium sm:table-cell">หลังผลิต</th>
                        <th className="px-3 py-2 text-left font-medium">สถานะ</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                    {sortRequirements(requirements).map(m => {
                        const tracked = m.status === 'OK'
                        const after = m.onHand - (m.requiredQty ?? 0)
                        return (
                            <tr key={`${m.itemId}-${m.status}`} className={cn((isShort(m) || isBlocking(m)) && 'bg-red-50')}>
                                <td className="px-3 py-2">
                                    <div className="font-medium text-gray-900">{m.itemName}</div>
                                    <div className="text-xs text-gray-500">
                                        {m.itemCode}
                                        {m.via && ` · จาก ${m.via}`}
                                        {isShort(m) && m.otherOnHand > 0 && ` · คลังอื่นมี ${formatQty(m.otherOnHand)} ${m.uomCode}`}
                                    </div>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                                    {m.requiredQty === null ? '—' : `${formatQty(m.requiredQty)} ${m.uomCode}`}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                                    {tracked ? formatQty(m.onHand) : '—'}
                                </td>
                                <td className={cn('hidden whitespace-nowrap px-3 py-2 text-right tabular-nums sm:table-cell', tracked && after < 0 && 'text-red-700')}>
                                    {tracked ? formatQty(after) : '—'}
                                </td>
                                <td className="px-3 py-2"><StatusText m={m} /></td>
                            </tr>
                        )
                    })}
                </tbody>
            </table>
        </div>
    )
}
