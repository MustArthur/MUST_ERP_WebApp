'use client'

import { useEffect, useState } from 'react'
import {
  useInventoryStore,
  useStockItemsWithBalance,
  useWarehousesWithStock,
} from '@/stores/inventory-store'
import { Warehouse, StockItemWithBalance, ItemType } from '@/types/inventory'
import { Item, Category, UnitOfMeasure, CreateItemInput, UpdateItemInput } from '@/types/item'
import {
  WarehouseCard,
  InventoryDetailModal,
  InventoryTable,
  WarehouseDetailModal,
  StockCountModal,
  type StockCountRow,
} from '@/components/inventory'
import { ItemFormModal } from '@/components/items'
import { TransactionFormModal } from '@/components/transactions'
import { TransactionType } from '@/types/inventory-transaction'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { useAccessStore } from '@/stores/access-store'
import { canEdit } from '@/lib/permissions'
import {
  Search,
  Warehouse as WarehouseIcon,
  Package,
  Plus,
  AlertTriangle,
  Clock,
  TrendingUp,
  TrendingDown,
  ClipboardCheck,
} from 'lucide-react'
import { getAllItems, getCategories, getUnitsOfMeasure, createItem, updateItem } from '@/lib/api/items'

export default function InventoryPage() {
  const {
    fetchWarehouses,
    fetchStockItems,
    fetchStockBalances,
    inventoryFilters,
    setInventoryFilters,
    isLoading,
    stockBalances,
    warehouses: allWarehouses,
  } = useInventoryStore()
  const access = useAccessStore((s) => s.access)
  const canCount = canEdit(access, 'inventory')

  const warehouses = useWarehousesWithStock()
  const stockItems = useStockItemsWithBalance()

  // Item master data for ItemFormModal
  const [allItems, setAllItems] = useState<Item[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [uoms, setUoms] = useState<UnitOfMeasure[]>([])

  // Modal state
  const [selectedWarehouse, setSelectedWarehouse] = useState<Warehouse | null>(null)
  const [selectedItem, setSelectedItem] = useState<StockItemWithBalance | null>(null)
  const [showWarehouseModal, setShowWarehouseModal] = useState(false)
  const [showItemModal, setShowItemModal] = useState(false)
  const [showFormModal, setShowFormModal] = useState(false)
  const [editingItem, setEditingItem] = useState<Item | null>(null)
  const [showAdjustModal, setShowAdjustModal] = useState(false)
  const [adjustType, setAdjustType] = useState<TransactionType>('ADJUST_IN')
  const [countRows, setCountRows] = useState<StockCountRow[]>([])
  const [countTitle, setCountTitle] = useState('ตั้งยอดจริง')
  const [showCountModal, setShowCountModal] = useState(false)
  const [countWarehouses, setCountWarehouses] = useState<{ id: string; name: string }[] | undefined>(undefined)

  // Load data on mount
  useEffect(() => {
    fetchWarehouses()
    fetchStockItems()
    fetchStockBalances()
    // Load item master data for the form
    Promise.all([getAllItems(), getCategories(), getUnitsOfMeasure()]).then(
      ([items, cats, units]) => {
        setAllItems(items)
        setCategories(cats)
        setUoms(units)
      }
    )
  }, [fetchWarehouses, fetchStockItems, fetchStockBalances])

  // Handlers
  const handleViewWarehouse = (warehouse: Warehouse) => {
    setSelectedWarehouse(warehouse)
    setShowWarehouseModal(true)
  }

  const handleViewItem = (item: StockItemWithBalance) => {
    setSelectedItem(item)
    setShowItemModal(true)
  }

  const handleEditItem = (item: { id: string }) => {
    // Find the full Item object by ID for ItemFormModal
    const fullItem = allItems.find(i => i.id === item.id) || null
    setEditingItem(fullItem)
    setShowItemModal(false)
    setShowFormModal(true)
  }

  const handleAddItem = () => {
    setEditingItem(null)
    setShowFormModal(true)
  }

  const handleAdjust = (type: TransactionType) => {
    setAdjustType(type)
    setShowAdjustModal(true)
  }

  const handleAdjustClose = () => {
    setShowAdjustModal(false)
    fetchStockItems()
    fetchStockBalances()
  }

  // Build stock-count rows (one per item + warehouse). Quantities are summed over lots/locations.
  const buildCountRows = (items: StockItemWithBalance[], includeEmptyWarehouses: boolean, allWarehousesMode = false): StockCountRow[] => {
    const rows: StockCountRow[] = []
    for (const item of items) {
      const byWarehouse = new Map<string, number>()
      for (const b of stockBalances) {
        if (b.itemId !== item.id) continue
        byWarehouse.set(b.warehouseId, (byWarehouse.get(b.warehouseId) || 0) + b.qty)
      }
      // Multi mode: every warehouse gets a row (0 when the item has no balance there yet)
      if (allWarehousesMode) {
        allWarehouses.forEach(w => { if (!byWarehouse.has(w.id)) byWarehouse.set(w.id, 0) })
        // An item with a default warehouse only appears in other warehouses if it actually has stock there
        if (item.defaultWarehouseId) {
          byWarehouse.forEach((qty, wid) => {
            if (wid !== item.defaultWarehouseId && qty === 0) byWarehouse.delete(wid)
          })
        }
      }
      // An item with no balance yet can be counted into any warehouse
      if (byWarehouse.size === 0 && includeEmptyWarehouses) {
        allWarehouses.forEach(w => byWarehouse.set(w.id, 0))
      }
      byWarehouse.forEach((qty, warehouseId) => {
        rows.push({
          itemId: item.id,
          itemCode: item.code,
          itemName: item.name,
          warehouseId,
          warehouseName: allWarehouses.find(w => w.id === warehouseId)?.name || '-',
          uom: item.uom,
          currentQty: qty,
        })
      })
    }
    return rows
  }

  const handleCountItem = (item: StockItemWithBalance) => {
    setCountTitle(`ตั้งยอดจริง: ${item.code}`)
    setCountWarehouses(undefined)
    setCountRows(buildCountRows([item], true))
    setShowCountModal(true)
  }

  const handleCountAll = () => {
    setCountTitle('ตั้งยอดจริงหลายรายการ')
    setCountWarehouses(allWarehouses.map(w => ({ id: w.id, name: w.name })))
    // Disabled (inactive) items are not counted
    setCountRows(buildCountRows(filteredItems.filter(i => i.isActive !== false), false, true))
    setShowCountModal(true)
  }

  const handleCountClose = () => {
    setShowCountModal(false)
    fetchStockItems()
    fetchStockBalances()
  }

  const handleSaveItem = async (data: CreateItemInput | UpdateItemInput, isNew: boolean) => {
    if (isNew) {
      await createItem(data as CreateItemInput)
    } else if (editingItem) {
      await updateItem(editingItem.id, data as UpdateItemInput)
    }
    // Refresh inventory data and item master
    fetchStockItems()
    fetchStockBalances()
    const items = await getAllItems()
    setAllItems(items)
  }

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setInventoryFilters({ search: e.target.value })
  }

  const handleTypeFilter = (type: ItemType | 'all') => {
    setInventoryFilters({ itemType: type })
  }

  // Filter stock items
  const filteredItems = stockItems.filter(item => {
    if (inventoryFilters.search) {
      const search = inventoryFilters.search.toLowerCase()
      if (
        !item.code.toLowerCase().includes(search) &&
        !item.name.toLowerCase().includes(search)
      ) {
        return false
      }
    }
    if (inventoryFilters.itemType !== 'all' && item.type !== inventoryFilters.itemType) {
      return false
    }
    if (inventoryFilters.status === 'low_stock' && !item.isLowStock) {
      return false
    }
    if (inventoryFilters.status === 'expiring' && !item.isExpiringSoon) {
      return false
    }
    return true
  })

  // Summary stats
  const lowStockCount = stockItems.filter(i => i.isLowStock).length
  const expiringCount = stockItems.filter(i => i.isExpiringSoon).length

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white shadow-sm border-b sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-4 py-4">
          <div className="flex flex-wrap justify-between items-center gap-3">
            <div className="flex items-center gap-4">
              <div>
                <h1 className="text-2xl font-bold text-gray-900">คลังสินค้า</h1>
                <p className="text-sm text-gray-500">จัดการวัตถุดิบและสินค้าสำเร็จรูป</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => handleAdjust('ADJUST_IN')}>
                <TrendingUp className="w-4 h-4 mr-2 text-emerald-600" />
                ปรับเพิ่ม
              </Button>
              <Button variant="outline" onClick={() => handleAdjust('ADJUST_OUT')}>
                <TrendingDown className="w-4 h-4 mr-2 text-orange-500" />
                ปรับลด
              </Button>
              {canCount && (
                <Button variant="outline" onClick={handleCountAll}>
                  <ClipboardCheck className="w-4 h-4 mr-2 text-blue-600" />
                  ตั้งยอดหลายรายการ
                </Button>
              )}
              <Button onClick={handleAddItem}>
                <Plus className="w-5 h-5 mr-2" />
                เพิ่มสินค้าใหม่
              </Button>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-6">
        {/* Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
          <div className="bg-white rounded-xl p-4 shadow-sm border">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 rounded-lg">
                <Package className="w-5 h-5 text-blue-600" />
              </div>
              <div>
                <p className="text-sm text-gray-500">รายการสินค้า</p>
                <p className="text-xl font-semibold">{stockItems.length}</p>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl p-4 shadow-sm border">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-red-100 rounded-lg">
                <AlertTriangle className="w-5 h-5 text-red-600" />
              </div>
              <div>
                <p className="text-sm text-gray-500">สต็อกต่ำ</p>
                <p className="text-xl font-semibold text-red-600">{lowStockCount}</p>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl p-4 shadow-sm border">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-orange-100 rounded-lg">
                <Clock className="w-5 h-5 text-orange-600" />
              </div>
              <div>
                <p className="text-sm text-gray-500">ใกล้หมดอายุ</p>
                <p className="text-xl font-semibold text-orange-600">{expiringCount}</p>
              </div>
            </div>
          </div>
        </div>

        {/* Tabs */}
        <Tabs defaultValue="warehouses" className="space-y-4">
          <TabsList className="bg-white border">
            <TabsTrigger value="warehouses" className="gap-2">
              <WarehouseIcon className="w-4 h-4" />
              คลังสินค้า
            </TabsTrigger>
            <TabsTrigger value="items" className="gap-2">
              <Package className="w-4 h-4" />
              รายการสินค้า
            </TabsTrigger>
          </TabsList>

          {/* Warehouses Tab */}
          <TabsContent value="warehouses">
            {warehouses.length === 0 ? (
              <div className="text-center py-12 bg-white rounded-xl border">
                <WarehouseIcon className="w-12 h-12 mx-auto text-gray-300 mb-3" />
                <h3 className="text-lg font-medium text-gray-900 mb-2">ยังไม่มีคลังสินค้าในระบบ</h3>
                <p className="text-gray-500">ติดต่อผู้ดูแลระบบเพื่อเพิ่มคลังสินค้า</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {warehouses.map(warehouse => (
                  <WarehouseCard
                    key={warehouse.id}
                    warehouse={warehouse}
                    onView={handleViewWarehouse}
                  />
                ))}
              </div>
            )}
          </TabsContent>

          {/* Items Tab */}
          <TabsContent value="items">
            {/* Filters */}
            <div className="bg-white rounded-xl p-4 mb-6 shadow-sm border">
              <div className="flex flex-col md:flex-row gap-4">
                {/* Search */}
                <div className="flex-1 relative">
                  <Search className="w-5 h-5 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <Input
                    type="text"
                    placeholder="ค้นหาด้วยรหัสหรือชื่อสินค้า..."
                    className="pl-10"
                    value={inventoryFilters.search}
                    onChange={handleSearchChange}
                  />
                </div>

                {/* Type Filter */}
                <div className="flex gap-2 flex-wrap">
                  <Button
                    variant={inventoryFilters.itemType === 'all' ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => handleTypeFilter('all')}
                  >
                    ทั้งหมด
                  </Button>
                  <Button
                    variant={inventoryFilters.itemType === 'RAW_MATERIAL' ? 'default' : 'outline'}
                    size="sm"
                    className={cn(
                      inventoryFilters.itemType === 'RAW_MATERIAL' && 'bg-blue-600 hover:bg-blue-700'
                    )}
                    onClick={() => handleTypeFilter('RAW_MATERIAL')}
                  >
                    วัตถุดิบ
                  </Button>
                  <Button
                    variant={inventoryFilters.itemType === 'SEMI_FINISHED' ? 'default' : 'outline'}
                    size="sm"
                    className={cn(
                      inventoryFilters.itemType === 'SEMI_FINISHED' && 'bg-yellow-600 hover:bg-yellow-700'
                    )}
                    onClick={() => handleTypeFilter('SEMI_FINISHED')}
                  >
                    กึ่งสำเร็จรูป
                  </Button>
                  <Button
                    variant={inventoryFilters.itemType === 'FINISHED_GOOD' ? 'default' : 'outline'}
                    size="sm"
                    className={cn(
                      inventoryFilters.itemType === 'FINISHED_GOOD' && 'bg-green-600 hover:bg-green-700'
                    )}
                    onClick={() => handleTypeFilter('FINISHED_GOOD')}
                  >
                    สินค้าสำเร็จรูป
                  </Button>
                  <Button
                    variant={inventoryFilters.itemType === 'PACKAGING' ? 'default' : 'outline'}
                    size="sm"
                    className={cn(
                      inventoryFilters.itemType === 'PACKAGING' && 'bg-purple-600 hover:bg-purple-700'
                    )}
                    onClick={() => handleTypeFilter('PACKAGING')}
                  >
                    บรรจุภัณฑ์
                  </Button>
                </div>

                {/* Status Filter */}
                <div className="flex gap-2">
                  {lowStockCount > 0 && (
                    <Button
                      variant={inventoryFilters.status === 'low_stock' ? 'destructive' : 'outline'}
                      size="sm"
                      onClick={() =>
                        setInventoryFilters({
                          status: inventoryFilters.status === 'low_stock' ? 'all' : 'low_stock',
                        })
                      }
                    >
                      <AlertTriangle className="w-4 h-4 mr-1" />
                      สต็อกต่ำ ({lowStockCount})
                    </Button>
                  )}
                  {expiringCount > 0 && (
                    <Button
                      variant={inventoryFilters.status === 'expiring' ? 'default' : 'outline'}
                      size="sm"
                      className={cn(
                        inventoryFilters.status === 'expiring' && 'bg-orange-600 hover:bg-orange-700'
                      )}
                      onClick={() =>
                        setInventoryFilters({
                          status: inventoryFilters.status === 'expiring' ? 'all' : 'expiring',
                        })
                      }
                    >
                      <Clock className="w-4 h-4 mr-1" />
                      ใกล้หมดอายุ ({expiringCount})
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {/* Loading State */}
            {isLoading && (
              <div className="text-center py-12">
                <div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-solid border-blue-600 border-r-transparent"></div>
                <p className="mt-2 text-gray-500">กำลังโหลด...</p>
              </div>
            )}

            {/* Items Table */}
            {!isLoading && filteredItems.length > 0 && (
              <InventoryTable
                items={filteredItems}
                onView={handleViewItem}
                onCount={canCount ? handleCountItem : undefined}
              />
            )}

            {/* Empty State */}
            {!isLoading && filteredItems.length === 0 && (
              <div className="text-center py-12 bg-white rounded-xl border">
                <Package className="w-12 h-12 mx-auto text-gray-300 mb-3" />
                <h3 className="text-lg font-medium text-gray-900 mb-2">ไม่พบรายการสินค้า</h3>
                <p className="text-gray-500 mb-4">
                  {inventoryFilters.search || inventoryFilters.itemType !== 'all' || inventoryFilters.status !== 'all'
                    ? 'ลองปรับเงื่อนไขการค้นหา'
                    : 'ยังไม่มีรายการสินค้าในระบบ'}
                </p>
                <Button onClick={handleAddItem}>
                  <Plus className="w-4 h-4 mr-2" />
                  เพิ่มสินค้าใหม่
                </Button>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </main>

      {/* Warehouse Detail Modal */}
      <WarehouseDetailModal
        warehouse={selectedWarehouse}
        isOpen={showWarehouseModal}
        onClose={() => setShowWarehouseModal(false)}
      />

      {/* Item Detail Modal */}
      <InventoryDetailModal
        item={selectedItem}
        isOpen={showItemModal}
        onClose={() => setShowItemModal(false)}
        onEdit={handleEditItem}
      />

      {/* Stock Adjustment Modal */}
      <TransactionFormModal
        isOpen={showAdjustModal}
        onClose={handleAdjustClose}
        defaultType={adjustType}
      />

      {/* Stock Count Modal */}
      <StockCountModal
        isOpen={showCountModal}
        onClose={handleCountClose}
        title={countTitle}
        rows={countRows}
        warehouses={countWarehouses}
      />

      {/* Item Form Modal (unified with /items page) */}
      <ItemFormModal
        item={editingItem}
        categories={categories}
        uoms={uoms}
        warehouses={warehouses}
        isOpen={showFormModal}
        onClose={() => setShowFormModal(false)}
        onSave={handleSaveItem}
      />
    </div>
  )
}
