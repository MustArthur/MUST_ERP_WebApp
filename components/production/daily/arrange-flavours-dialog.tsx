'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react'
import {
    closestCenter, DndContext, DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors,
} from '@dnd-kit/core'
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { saveFlavourPrefs } from '@/lib/api/daily-production'
import { cn } from '@/lib/utils'
import { FlavourPref } from '@/types/daily-production'

export interface ArrangeItem {
    code: string
    name: string
    hidden: boolean
}

interface Props {
    items: ArrangeItem[]
    onClose: () => void
    onSaved: (prefs: FlavourPref[]) => void
}

export function ArrangeFlavoursDialog({ items, onClose, onSaved }: Props) {
    const [list, setList] = useState(items)
    const [saving, setSaving] = useState(false)
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
    )
    const shown = list.filter(i => !i.hidden).length

    const move = (from: number, to: number) => setList(l => arrayMove(l, from, to))
    const handleDragEnd = ({ active, over }: DragEndEvent) => {
        if (!over || active.id === over.id) return
        move(list.findIndex(i => i.code === active.id), list.findIndex(i => i.code === over.id))
    }
    const setHidden = (code: string, hidden: boolean) =>
        setList(l => l.map(i => (i.code === code ? { ...i, hidden } : i)))

    const handleSave = async () => {
        setSaving(true)
        try {
            const prefs = list.map((i, index) => ({ recipeCode: i.code, sortOrder: index, isHidden: i.hidden }))
            await saveFlavourPrefs(prefs)
            toast.success('บันทึกรายการสูตรแล้ว')
            onSaved(prefs)
            onClose()
        } catch (e) {
            toast.error(e instanceof Error ? e.message : 'บันทึกรายการสูตรไม่สำเร็จ')
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open onOpenChange={open => !open && !saving && onClose()}>
            <DialogContent className="flex max-h-[90vh] max-w-lg flex-col">
                <DialogHeader>
                    <DialogTitle>จัดรายการสูตร</DialogTitle>
                    <DialogDescription>
                        ติ๊กเฉพาะรสที่ต้องการให้แสดง ลากหรือกดลูกศรเพื่อเรียงลำดับ ใช้ร่วมกันทั้งทีม
                    </DialogDescription>
                </DialogHeader>
                <div className="flex items-center justify-between text-sm">
                    <span className="text-gray-500">แสดง {shown} จาก {list.length} รส</span>
                    <div className="flex gap-1">
                        <Button variant="ghost" size="sm" onClick={() => setList(l => l.map(i => ({ ...i, hidden: false })))}>เลือกทั้งหมด</Button>
                        <Button variant="ghost" size="sm" onClick={() => setList(l => l.map(i => ({ ...i, hidden: true })))}>ไม่เลือกเลย</Button>
                    </div>
                </div>
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                    <SortableContext items={list.map(i => i.code)} strategy={verticalListSortingStrategy}>
                        <ul className="min-h-0 flex-1 divide-y overflow-y-auto rounded-lg border">
                            {list.map((item, index) => (
                                <Row
                                    key={item.code}
                                    item={item}
                                    isFirst={index === 0}
                                    isLast={index === list.length - 1}
                                    onToggle={hidden => setHidden(item.code, hidden)}
                                    onUp={() => move(index, index - 1)}
                                    onDown={() => move(index, index + 1)}
                                />
                            ))}
                        </ul>
                    </SortableContext>
                </DndContext>
                <DialogFooter className="gap-2">
                    <Button variant="outline" onClick={onClose} disabled={saving}>ปิด</Button>
                    <Button onClick={handleSave} disabled={saving}>{saving ? 'กำลังบันทึก...' : 'บันทึก'}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

interface RowProps {
    item: ArrangeItem
    isFirst: boolean
    isLast: boolean
    onToggle: (hidden: boolean) => void
    onUp: () => void
    onDown: () => void
}

function Row({ item, isFirst, isLast, onToggle, onUp, onDown }: RowProps) {
    const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.code })

    return (
        <li
            ref={setNodeRef}
            style={{ transform: CSS.Translate.toString(transform), transition }}
            className={cn('flex items-center gap-2 bg-white px-2 py-1', isDragging && 'relative z-10 shadow-md')}
        >
            <button
                type="button"
                ref={setActivatorNodeRef}
                {...attributes}
                {...listeners}
                aria-label={`ลาก ${item.name}`}
                className="cursor-grab touch-none p-2 text-gray-400"
            >
                <GripVertical className="h-4 w-4" />
            </button>
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-1">
                <Checkbox checked={!item.hidden} onCheckedChange={v => onToggle(v !== true)} aria-label={`แสดง ${item.name}`} />
                <span className={cn('min-w-0', item.hidden && 'opacity-50')}>
                    <span className="block truncate text-sm font-medium text-gray-900">{item.name}</span>
                    <span className="block truncate text-xs text-gray-500">{item.code}</span>
                </span>
            </label>
            <Button variant="ghost" size="icon" aria-label={`เลื่อน ${item.name} ขึ้น`} disabled={isFirst} onClick={onUp}>
                <ArrowUp className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" aria-label={`เลื่อน ${item.name} ลง`} disabled={isLast} onClick={onDown}>
                <ArrowDown className="h-4 w-4" />
            </Button>
        </li>
    )
}
