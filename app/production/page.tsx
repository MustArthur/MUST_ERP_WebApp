'use client'

import { DailyProductionPanel } from '@/components/production/daily/daily-production-panel'
import { DailyStockSummary } from '@/components/production/daily/daily-stock-summary'
import { WorkOrdersPanel } from '@/components/production/work-orders-panel'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { canEdit } from '@/lib/permissions'
import { useAccessStore } from '@/stores/access-store'

export default function ProductionPage() {
  const editable = useAccessStore(s => canEdit(s.access, 'production'))

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="sticky top-0 z-40 border-b bg-white shadow-sm">
        <div className="mx-auto max-w-7xl px-4 py-4">
          <h1 className="text-2xl font-bold text-gray-900">การผลิต</h1>
          <p className="text-sm text-gray-500">ลงจำนวน Batch ประจำวันและตัดสต็อกวัตถุดิบ</p>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6">
        <Tabs defaultValue="daily">
          <TabsList className="mb-4 max-w-full justify-start overflow-x-auto">
            <TabsTrigger value="daily">ผลิตวันนี้</TabsTrigger>
            <TabsTrigger value="stock">สต็อกรายวัน</TabsTrigger>
            <TabsTrigger value="work-orders">ใบสั่งผลิต (ตัวอย่าง)</TabsTrigger>
          </TabsList>
          <TabsContent value="daily"><DailyProductionPanel canEdit={editable} /></TabsContent>
          <TabsContent value="stock"><DailyStockSummary /></TabsContent>
          <TabsContent value="work-orders"><WorkOrdersPanel canEdit={editable} /></TabsContent>
        </Tabs>
      </main>
    </div>
  )
}
