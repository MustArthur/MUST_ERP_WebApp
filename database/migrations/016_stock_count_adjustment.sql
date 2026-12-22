-- 016_stock_count_adjustment.sql
-- Set the physical-count quantity of an item in a warehouse.
-- Computes the delta against the current stock_on_hand total, applies it atomically,
-- writes one ADJUST_IN / ADJUST_OUT ledger row (reference_type = 'ADJUSTMENT') and stamps last_count_date.
-- Requires edit permission on the 'inventory' page.

CREATE OR REPLACE FUNCTION public.erp_set_stock_count(
    p_item_id UUID,
    p_warehouse_id UUID,
    p_counted_qty NUMERIC,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_before   NUMERIC := 0;
    v_delta    NUMERIC;
    v_remain   NUMERIC;
    v_uom_id   UUID;
    v_take     NUMERIC;
    v_row      RECORD;
    v_type     public.transaction_type;
    v_prefix   TEXT;
    v_txn_no   TEXT;
    v_reason   TEXT := btrim(coalesce(p_reason, ''));
BEGIN
    IF NOT public.erp_can_edit(ARRAY['inventory']) THEN
        RAISE EXCEPTION 'ไม่มีสิทธิ์ปรับยอดสต็อก';
    END IF;
    IF p_counted_qty IS NULL OR p_counted_qty < 0 THEN
        RAISE EXCEPTION 'ยอดนับจริงต้องไม่ติดลบ';
    END IF;
    IF v_reason = '' THEN
        RAISE EXCEPTION 'กรุณาระบุเหตุผลในการปรับยอด';
    END IF;

    -- Lock every balance row of this item in this warehouse and total it
    SELECT coalesce(sum(qty_on_hand), 0)
      INTO v_before
      FROM (
          SELECT qty_on_hand FROM public.stock_on_hand
           WHERE item_id = p_item_id AND warehouse_id = p_warehouse_id
           FOR UPDATE
      ) s;

    v_delta := p_counted_qty - v_before;

    -- Unit of the existing balance rows, else the item's stock/base unit
    SELECT uom_id INTO v_uom_id
      FROM public.stock_on_hand
     WHERE item_id = p_item_id AND warehouse_id = p_warehouse_id
     ORDER BY last_movement_date DESC NULLS LAST, created_at DESC
     LIMIT 1;
    IF v_uom_id IS NULL THEN
        SELECT coalesce(stock_uom_id, base_uom_id) INTO v_uom_id
          FROM public.items WHERE id = p_item_id;
    END IF;
    IF v_uom_id IS NULL THEN
        RAISE EXCEPTION 'ไม่พบหน่วยนับของสินค้า';
    END IF;

    IF v_delta > 0 THEN
        -- Add to the most recently moved row, or create one
        SELECT id INTO v_row
          FROM public.stock_on_hand
         WHERE item_id = p_item_id AND warehouse_id = p_warehouse_id
         ORDER BY (lot_id IS NULL) DESC, last_movement_date DESC NULLS LAST, created_at DESC
         LIMIT 1;
        IF FOUND THEN
            UPDATE public.stock_on_hand
               SET qty_on_hand = qty_on_hand + v_delta,
                   last_movement_date = now(), last_count_date = current_date, updated_at = now()
             WHERE id = v_row.id;
        ELSE
            INSERT INTO public.stock_on_hand (item_id, warehouse_id, qty_on_hand, uom_id, last_movement_date, last_count_date)
            VALUES (p_item_id, p_warehouse_id, v_delta, v_uom_id, now(), current_date);
        END IF;
    ELSIF v_delta < 0 THEN
        -- Deduct oldest rows first, never below zero
        v_remain := -v_delta;
        FOR v_row IN
            SELECT id, qty_on_hand FROM public.stock_on_hand
             WHERE item_id = p_item_id AND warehouse_id = p_warehouse_id AND qty_on_hand > 0
             ORDER BY last_movement_date ASC NULLS FIRST, created_at ASC
        LOOP
            EXIT WHEN v_remain <= 0;
            v_take := least(v_row.qty_on_hand, v_remain);
            UPDATE public.stock_on_hand
               SET qty_on_hand = qty_on_hand - v_take,
                   last_movement_date = now(), last_count_date = current_date, updated_at = now()
             WHERE id = v_row.id;
            v_remain := v_remain - v_take;
        END LOOP;
    END IF;

    -- Stamp the count date on every row of this item/warehouse
    UPDATE public.stock_on_hand
       SET last_count_date = current_date
     WHERE item_id = p_item_id AND warehouse_id = p_warehouse_id;

    -- Ledger row (skipped when nothing changed)
    IF v_delta <> 0 THEN
        v_type   := CASE WHEN v_delta > 0 THEN 'ADJUST_IN' ELSE 'ADJUST_OUT' END;
        v_prefix := CASE WHEN v_delta > 0 THEN 'ADI' ELSE 'ADO' END;
        v_txn_no := v_prefix || '-' || to_char(now(), 'YYYYMMDD') || '-'
                    || lpad((floor(random() * 1000000))::INT::TEXT, 6, '0');

        INSERT INTO public.inventory_transactions (
            transaction_no, transaction_type, item_id,
            from_warehouse_id, to_warehouse_id, qty, uom_id,
            reference_type, notes, created_by, is_posted
        ) VALUES (
            v_txn_no, v_type, p_item_id,
            CASE WHEN v_delta < 0 THEN p_warehouse_id END,
            CASE WHEN v_delta > 0 THEN p_warehouse_id END,
            abs(v_delta), v_uom_id,
            'ADJUSTMENT',
            'ตั้งยอดจริง: ' || v_reason || ' (ก่อน ' || v_before || ' → หลัง ' || p_counted_qty || ')',
            auth.uid(), true
        );
    END IF;

    RETURN jsonb_build_object('before', v_before, 'after', p_counted_qty, 'delta', v_delta);
END;
$$;

-- Batch version: all-or-nothing. p_counts = [{"item_id": "...", "warehouse_id": "...", "counted_qty": 12.5}, ...]
CREATE OR REPLACE FUNCTION public.erp_set_stock_counts(p_counts JSONB, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_el JSONB;
    v_out JSONB := '[]'::JSONB;
BEGIN
    FOR v_el IN SELECT * FROM jsonb_array_elements(p_counts)
    LOOP
        v_out := v_out || jsonb_build_array(
            public.erp_set_stock_count(
                (v_el->>'item_id')::UUID,
                (v_el->>'warehouse_id')::UUID,
                (v_el->>'counted_qty')::NUMERIC,
                p_reason
            ) || jsonb_build_object('item_id', v_el->>'item_id', 'warehouse_id', v_el->>'warehouse_id')
        );
    END LOOP;
    RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.erp_set_stock_count(UUID, UUID, NUMERIC, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.erp_set_stock_counts(JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_set_stock_count(UUID, UUID, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.erp_set_stock_counts(JSONB, TEXT) TO authenticated;
