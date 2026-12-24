-- 017_daily_production.sql
-- Daily production: plan batches per flavour, then confirm to deduct raw materials.
--
-- Unit rule: stock_on_hand.qty_on_hand is always in the item's STOCK unit
-- (items.stock_uom_id); 1 stock unit = stock_conversion_factor base units.
-- erp_to_stock_qty() below must stay in step with lib/stock-units.ts.
--
-- Run the whole file at once in the SQL Editor. Safe to re-run.

BEGIN;

-- ------------------------------------------
-- 1. Schema
-- ------------------------------------------

ALTER TABLE public.items
    ADD COLUMN IF NOT EXISTS is_stock_tracked BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS public.daily_productions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    production_date DATE NOT NULL,
    recipe_code VARCHAR(50) NOT NULL,
    recipe_id UUID REFERENCES public.recipes(id) ON DELETE SET NULL, -- version used, set on confirm
    planned_batches NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (planned_batches >= 0),
    actual_batches NUMERIC(10,2) CHECK (actual_batches > 0),
    status TEXT NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED', 'DONE', 'CANCELLED')),
    note TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    confirmed_by UUID,
    confirmed_at TIMESTAMPTZ,
    cancelled_by UUID,
    cancelled_at TIMESTAMPTZ
);

-- One live row per flavour per day; cancelled rows stay as history
CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_productions_live
    ON public.daily_productions (production_date, recipe_code) WHERE status <> 'CANCELLED';

-- Semi-products (SP-) are not stocked: 1 stock unit of item_id uses
-- source_qty_per_unit stock units of source_item_id
CREATE TABLE IF NOT EXISTS public.material_conversions (
    item_id UUID PRIMARY KEY REFERENCES public.items(id) ON DELETE CASCADE,
    source_item_id UUID NOT NULL REFERENCES public.items(id),
    source_qty_per_unit NUMERIC(18,6) NOT NULL CHECK (source_qty_per_unit > 0),
    updated_by UUID DEFAULT auth.uid(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (item_id <> source_item_id)
);

CREATE INDEX IF NOT EXISTS idx_inventory_transactions_reference
    ON public.inventory_transactions (reference_type, reference_id);

ALTER TABLE public.daily_productions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.material_conversions ENABLE ROW LEVEL SECURITY;

-- daily_productions is written only through the functions below
DROP POLICY IF EXISTS "ERP read" ON public.daily_productions;
CREATE POLICY "ERP read" ON public.daily_productions FOR SELECT TO authenticated
    USING ((SELECT public.erp_is_member()));

DROP POLICY IF EXISTS "ERP read" ON public.material_conversions;
CREATE POLICY "ERP read" ON public.material_conversions FOR SELECT TO authenticated
    USING ((SELECT public.erp_is_member()));
DROP POLICY IF EXISTS "ERP insert" ON public.material_conversions;
CREATE POLICY "ERP insert" ON public.material_conversions FOR INSERT TO authenticated
    WITH CHECK ((SELECT public.erp_can_edit(ARRAY['production'])));
DROP POLICY IF EXISTS "ERP update" ON public.material_conversions;
CREATE POLICY "ERP update" ON public.material_conversions FOR UPDATE TO authenticated
    USING ((SELECT public.erp_can_edit(ARRAY['production'])))
    WITH CHECK ((SELECT public.erp_can_edit(ARRAY['production'])));
DROP POLICY IF EXISTS "ERP delete" ON public.material_conversions;
CREATE POLICY "ERP delete" ON public.material_conversions FOR DELETE TO authenticated
    USING ((SELECT public.erp_can_edit(ARRAY['production'])));

REVOKE ALL ON public.daily_productions, public.material_conversions FROM anon;
REVOKE ALL ON public.daily_productions FROM authenticated;
GRANT SELECT ON public.daily_productions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.material_conversions TO authenticated;

-- ------------------------------------------
-- 2. Data fixes that need no judgement
-- ------------------------------------------

UPDATE public.items SET is_stock_tracked = FALSE WHERE code = 'RM-WATER';

-- KG stocked, G used, but the factor was never set
UPDATE public.items i SET stock_conversion_factor = 1000
  FROM public.units_of_measure b, public.units_of_measure s
 WHERE i.code IN ('SP-CHICKEN', 'RM-THAITEFLAVOR') AND i.stock_conversion_factor = 1
   AND b.id = i.base_uom_id AND b.code = 'G' AND s.id = i.stock_uom_id AND s.code = 'KG';

-- Balances were counted in stock units but labelled with the first receipt's unit.
-- Only the label changes, never the number.
UPDATE public.stock_on_hand soh SET uom_id = i.stock_uom_id
  FROM public.items i
 WHERE i.id = soh.item_id AND i.code LIKE 'RM-%'
   AND i.stock_uom_id IS NOT NULL AND soh.uom_id <> i.stock_uom_id;

-- ------------------------------------------
-- 3. Calculation
-- ------------------------------------------

-- Returns NULL when the units cannot be converted
CREATE OR REPLACE FUNCTION public.erp_to_stock_qty(
    p_qty NUMERIC, p_from TEXT, p_base TEXT, p_stock TEXT, p_factor NUMERIC
)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    WITH u AS (
        SELECT CASE WHEN p_from  = 'BOXES' THEN 'BOX' ELSE p_from  END AS f,
               CASE WHEN p_base  = 'BOXES' THEN 'BOX' ELSE p_base  END AS b,
               CASE WHEN p_stock = 'BOXES' THEN 'BOX' ELSE coalesce(p_stock, p_base) END AS s
    ), b AS (
        -- quantity in base units
        SELECT u.s, u.b AS base,
               CASE WHEN u.f = u.s THEN NULL
                    WHEN u.f = u.b THEN p_qty
                    WHEN (u.f, u.b) IN (('KG','G'), ('L','ML')) THEN p_qty * 1000
                    WHEN (u.f, u.b) IN (('G','KG'), ('ML','L')) THEN p_qty / 1000
               END AS base_qty,
               u.f
          FROM u
    )
    SELECT CASE WHEN f = s THEN p_qty
                WHEN base_qty IS NULL THEN NULL
                WHEN base = s THEN base_qty
                WHEN (base, s) IN (('G','KG'), ('ML','L')) THEN base_qty / 1000
                WHEN (base, s) IN (('KG','G'), ('L','ML')) THEN base_qty * 1000
                WHEN coalesce(p_factor, 1) IN (0, 1) THEN NULL -- factor never set
                ELSE base_qty / p_factor
           END
      FROM b
$$;

CREATE OR REPLACE FUNCTION public.erp_active_recipe_id(p_code TEXT)
RETURNS UUID
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT id FROM public.recipes
     WHERE code = p_code AND status = 'ACTIVE'
     ORDER BY version DESC LIMIT 1
$$;

-- Raw materials needed for p_lines = [{"recipe_code": "...", "batches": 3}, ...]
-- Used by both the availability check and the actual deduction.
-- status: OK | UNTRACKED (never deducted) | NO_CONVERSION (SP without a ratio, skipped)
--         NO_FACTOR / NO_WAREHOUSE (block confirming)
CREATE OR REPLACE FUNCTION public.erp_material_requirements(p_lines JSONB)
RETURNS TABLE (
    item_id UUID, item_code TEXT, item_name TEXT, uom_id UUID, uom_code TEXT,
    warehouse_id UUID, warehouse_name TEXT,
    required_qty NUMERIC, on_hand NUMERIC, other_on_hand NUMERIC,
    status TEXT, via TEXT, last_count_date DATE
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    WITH input AS (
        SELECT public.erp_active_recipe_id(e->>'recipe_code') AS recipe_id,
               (e->>'batches')::NUMERIC AS batches
          FROM jsonb_array_elements(p_lines) e
    ), used AS (
        SELECT rl.item_id, i.code::TEXT AS code,
               public.erp_to_stock_qty(
                   rl.qty_per_batch * (1 + coalesce(rl.scrap_percent, 0) / 100) * input.batches,
                   ru.code, bu.code, su.code, i.stock_conversion_factor) AS qty,
               i.is_stock_tracked, mc.source_item_id, mc.source_qty_per_unit
          FROM input
          JOIN public.recipe_lines rl ON rl.recipe_id = input.recipe_id
          JOIN public.items i ON i.id = rl.item_id
          JOIN public.units_of_measure ru ON ru.id = rl.uom_id
          JOIN public.units_of_measure bu ON bu.id = i.base_uom_id
          LEFT JOIN public.units_of_measure su ON su.id = i.stock_uom_id
          LEFT JOIN public.material_conversions mc ON mc.item_id = i.id
         WHERE input.batches > 0
    ), resolved AS (
        SELECT CASE WHEN qty IS NULL THEN used.item_id ELSE coalesce(source_item_id, used.item_id) END AS item_id,
               CASE WHEN source_item_id IS NOT NULL THEN qty * source_qty_per_unit ELSE qty END AS qty,
               CASE WHEN NOT is_stock_tracked THEN 'UNTRACKED'
                    WHEN qty IS NULL THEN 'NO_FACTOR'
                    WHEN source_item_id IS NULL AND code LIKE 'SP-%' THEN 'NO_CONVERSION'
                    ELSE 'OK' END AS status,
               CASE WHEN source_item_id IS NOT NULL THEN code END AS via
          FROM used
    ), total AS (
        SELECT r.item_id, r.status, sum(r.qty) AS qty,
               string_agg(DISTINCT r.via, ', ') AS via
          FROM resolved r GROUP BY r.item_id, r.status
    )
    SELECT t.item_id, i.code::TEXT, i.name::TEXT, u.id, u.code::TEXT,
           w.id, w.name::TEXT,
           round(t.qty, 4), coalesce(s.here, 0), coalesce(s.elsewhere, 0),
           CASE WHEN t.status = 'OK' AND w.id IS NULL THEN 'NO_WAREHOUSE' ELSE t.status END,
           t.via, s.counted
      FROM total t
      JOIN public.items i ON i.id = t.item_id
      JOIN public.units_of_measure u ON u.id = coalesce(i.stock_uom_id, i.base_uom_id)
      LEFT JOIN public.warehouses w ON w.id = i.default_warehouse_id
      LEFT JOIN LATERAL (
          SELECT sum(soh.qty_on_hand) FILTER (WHERE soh.warehouse_id = w.id) AS here,
                 sum(soh.qty_on_hand) FILTER (WHERE soh.warehouse_id IS DISTINCT FROM w.id
                                                AND sw.type::TEXT <> 'QUARANTINE') AS elsewhere,
                 max(soh.last_count_date) FILTER (WHERE soh.warehouse_id = w.id) AS counted
            FROM public.stock_on_hand soh
            JOIN public.warehouses sw ON sw.id = soh.warehouse_id
           WHERE soh.item_id = t.item_id
      ) s ON TRUE
     ORDER BY i.code
$$;

-- ------------------------------------------
-- 4. Actions
-- ------------------------------------------

-- p_lines holds only the flavours that changed. 0 batches removes the planned row.
-- Confirmed rows are never touched.
CREATE OR REPLACE FUNCTION public.erp_save_daily_plan(p_date DATE, p_lines JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_line JSONB;
    v_code TEXT;
    v_batches NUMERIC;
BEGIN
    IF NOT public.erp_can_edit(ARRAY['production']) THEN
        RAISE EXCEPTION 'ไม่มีสิทธิ์แก้ไขแผนการผลิต';
    END IF;
    IF p_date IS NULL OR p_date < (now() AT TIME ZONE 'Asia/Bangkok')::DATE - 7 THEN
        RAISE EXCEPTION 'บันทึกย้อนหลังได้ไม่เกิน 7 วัน';
    END IF;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
    LOOP
        v_code := v_line->>'recipe_code';
        v_batches := (v_line->>'batches')::NUMERIC;
        IF v_batches IS NULL OR v_batches < 0 THEN
            RAISE EXCEPTION 'จำนวน Batch ไม่ถูกต้อง (%)', v_code;
        END IF;

        IF v_batches = 0 THEN
            DELETE FROM public.daily_productions
             WHERE production_date = p_date AND recipe_code = v_code AND status = 'PLANNED';
            CONTINUE;
        END IF;

        IF public.erp_active_recipe_id(v_code) IS NULL THEN
            RAISE EXCEPTION 'ไม่พบสูตรที่ใช้งานอยู่: %', v_code;
        END IF;

        INSERT INTO public.daily_productions (production_date, recipe_code, planned_batches, created_by)
        VALUES (p_date, v_code, v_batches, auth.uid())
        ON CONFLICT (production_date, recipe_code) WHERE status <> 'CANCELLED'
        DO UPDATE SET planned_batches = EXCLUDED.planned_batches, updated_at = now()
           WHERE public.daily_productions.status = 'PLANNED';
    END LOOP;
END;
$$;

-- Deducts every material of one flavour, or nothing at all.
CREATE OR REPLACE FUNCTION public.erp_confirm_daily_production(
    p_id UUID, p_actual_batches NUMERIC, p_allow_negative BOOLEAN DEFAULT FALSE, p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_run     public.daily_productions%ROWTYPE;
    v_today   DATE := (now() AT TIME ZONE 'Asia/Bangkok')::DATE;
    v_lines   JSONB;
    v_recipe  UUID;
    v_req     RECORD;
    v_row     RECORD;
    v_remain  NUMERIC;
    v_take    NUMERIC;
    v_last    UUID;
    v_list    TEXT;
    v_count   INT := 0;
BEGIN
    IF NOT public.erp_can_edit(ARRAY['production']) THEN
        RAISE EXCEPTION 'ไม่มีสิทธิ์ยืนยันการผลิต';
    END IF;
    IF p_actual_batches IS NULL OR p_actual_batches <= 0 THEN
        RAISE EXCEPTION 'จำนวน Batch ที่ผลิตจริงต้องมากกว่า 0';
    END IF;

    -- The row lock makes a double tap wait, then fail the status check
    SELECT * INTO v_run FROM public.daily_productions WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ไม่พบรายการผลิต';
    END IF;
    IF v_run.status <> 'PLANNED' THEN
        RAISE EXCEPTION 'รายการนี้ยืนยันหรือยกเลิกไปแล้ว';
    END IF;
    IF v_run.production_date > v_today THEN
        RAISE EXCEPTION 'ยังไม่ถึงวันผลิต';
    END IF;
    IF v_run.production_date < v_today - 7 THEN
        RAISE EXCEPTION 'ยืนยันย้อนหลังได้ไม่เกิน 7 วัน';
    END IF;

    v_recipe := public.erp_active_recipe_id(v_run.recipe_code);
    IF v_recipe IS NULL OR NOT EXISTS (SELECT 1 FROM public.recipe_lines WHERE recipe_id = v_recipe) THEN
        RAISE EXCEPTION 'ไม่พบสูตรที่ใช้งานอยู่ หรือสูตรไม่มีวัตถุดิบ: %', v_run.recipe_code;
    END IF;
    v_lines := jsonb_build_array(jsonb_build_object('recipe_code', v_run.recipe_code, 'batches', p_actual_batches));

    -- Same lock order for everyone, so two flavours sharing materials cannot deadlock.
    -- The item lock also covers materials that have no balance row yet.
    PERFORM 1 FROM public.items
      WHERE id IN (SELECT r.item_id FROM public.erp_material_requirements(v_lines) r)
      ORDER BY id FOR NO KEY UPDATE;
    PERFORM 1 FROM public.stock_on_hand
      WHERE item_id IN (SELECT r.item_id FROM public.erp_material_requirements(v_lines) r)
      ORDER BY id FOR UPDATE;

    SELECT string_agg(r.item_code, ', ') INTO v_list
      FROM public.erp_material_requirements(v_lines) r WHERE r.status IN ('NO_FACTOR', 'NO_WAREHOUSE');
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'กรุณาตั้งหน่วยแปลงหรือคลังเริ่มต้นของ: %', v_list;
    END IF;

    IF NOT coalesce(p_allow_negative, FALSE) THEN
        SELECT string_agg(r.item_code, ', ') INTO v_list
          FROM public.erp_material_requirements(v_lines) r
         WHERE r.status = 'OK' AND r.required_qty > r.on_hand;
        IF v_list IS NOT NULL THEN
            RAISE EXCEPTION 'วัตถุดิบไม่พอ: %', v_list USING HINT = 'SHORTAGE';
        END IF;
    END IF;

    FOR v_req IN
        SELECT * FROM public.erp_material_requirements(v_lines) r
         WHERE r.status = 'OK' AND r.required_qty > 0
    LOOP
        -- Oldest rows first; whatever is missing goes negative on the newest row
        v_remain := v_req.required_qty;
        v_last := NULL;
        FOR v_row IN
            SELECT id, qty_on_hand FROM public.stock_on_hand
             WHERE item_id = v_req.item_id AND warehouse_id = v_req.warehouse_id
             ORDER BY created_at, id
        LOOP
            v_last := v_row.id;
            v_take := least(greatest(v_row.qty_on_hand, 0), v_remain);
            IF v_take > 0 THEN
                UPDATE public.stock_on_hand
                   SET qty_on_hand = qty_on_hand - v_take, last_movement_date = now()
                 WHERE id = v_row.id;
                v_remain := v_remain - v_take;
            END IF;
        END LOOP;

        IF v_remain > 0 AND v_last IS NOT NULL THEN
            UPDATE public.stock_on_hand
               SET qty_on_hand = qty_on_hand - v_remain, last_movement_date = now()
             WHERE id = v_last;
        ELSIF v_remain > 0 THEN
            INSERT INTO public.stock_on_hand (item_id, warehouse_id, qty_on_hand, uom_id, last_movement_date)
            VALUES (v_req.item_id, v_req.warehouse_id, -v_remain, v_req.uom_id, now());
        END IF;

        INSERT INTO public.inventory_transactions (
            transaction_no, transaction_type, transaction_date, item_id, from_warehouse_id,
            qty, uom_id, reference_type, reference_id, reference_no, notes, created_by, is_posted
        ) VALUES (
            'POT-' || to_char(v_run.production_date, 'YYYYMMDD') || '-'
                || upper(substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 12)),
            'PRODUCTION_OUT',
            CASE WHEN v_run.production_date = v_today THEN now()
                 ELSE (v_run.production_date + TIME '12:00') AT TIME ZONE 'Asia/Bangkok' END,
            v_req.item_id, v_req.warehouse_id, v_req.required_qty, v_req.uom_id,
            'DAILY_PRODUCTION', p_id, v_run.recipe_code,
            'ผลิต ' || v_run.recipe_code || ' ' || trim_scale(p_actual_batches) || ' Batch',
            auth.uid(), TRUE
        );
        v_count := v_count + 1;
    END LOOP;

    UPDATE public.daily_productions
       SET status = 'DONE', actual_batches = p_actual_batches, recipe_id = v_recipe,
           note = nullif(btrim(coalesce(p_note, '')), ''),
           confirmed_by = auth.uid(), confirmed_at = now(), updated_at = now()
     WHERE id = p_id;

    RETURN jsonb_build_object('deducted', v_count);
END;
$$;

-- Puts every deducted quantity back and reopens the plan so it can be confirmed again.
CREATE OR REPLACE FUNCTION public.erp_cancel_daily_production(p_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_run public.daily_productions%ROWTYPE;
    v_txn RECORD;
    v_row UUID;
BEGIN
    IF NOT public.erp_can_edit(ARRAY['production']) THEN
        RAISE EXCEPTION 'ไม่มีสิทธิ์ยกเลิกการผลิต';
    END IF;

    SELECT * INTO v_run FROM public.daily_productions WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR v_run.status <> 'DONE' THEN
        RAISE EXCEPTION 'ยกเลิกได้เฉพาะรายการที่ยืนยันแล้ว';
    END IF;

    PERFORM 1 FROM public.items
      WHERE id IN (SELECT t.item_id FROM public.inventory_transactions t
                    WHERE t.reference_type = 'DAILY_PRODUCTION' AND t.reference_id = p_id)
      ORDER BY id FOR NO KEY UPDATE;

    FOR v_txn IN
        SELECT * FROM public.inventory_transactions
         WHERE reference_type = 'DAILY_PRODUCTION' AND reference_id = p_id
           AND transaction_type = 'PRODUCTION_OUT' AND is_posted
         ORDER BY item_id
    LOOP
        SELECT id INTO v_row FROM public.stock_on_hand
         WHERE item_id = v_txn.item_id AND warehouse_id = v_txn.from_warehouse_id
         ORDER BY created_at DESC, id DESC LIMIT 1;
        IF FOUND THEN
            UPDATE public.stock_on_hand
               SET qty_on_hand = qty_on_hand + v_txn.qty, last_movement_date = now()
             WHERE id = v_row;
        ELSE
            INSERT INTO public.stock_on_hand (item_id, warehouse_id, qty_on_hand, uom_id, last_movement_date)
            VALUES (v_txn.item_id, v_txn.from_warehouse_id, v_txn.qty, v_txn.uom_id, now());
        END IF;

        -- Dated like the original so that day's usage nets to zero
        INSERT INTO public.inventory_transactions (
            transaction_no, transaction_type, transaction_date, item_id, to_warehouse_id,
            qty, uom_id, reference_type, reference_id, reference_no, notes, created_by, is_posted
        ) VALUES (
            'VOID-' || v_txn.transaction_no, 'PRODUCTION_IN', v_txn.transaction_date,
            v_txn.item_id, v_txn.from_warehouse_id, v_txn.qty, v_txn.uom_id,
            'DAILY_PRODUCTION', p_id, v_run.recipe_code,
            'ยกเลิกรายการ ' || v_txn.transaction_no, auth.uid(), TRUE
        );
        UPDATE public.inventory_transactions
           SET is_posted = FALSE, notes = coalesce(notes || ' ', '') || '[VOIDED]'
         WHERE id = v_txn.id;
    END LOOP;

    UPDATE public.daily_productions
       SET status = 'CANCELLED', cancelled_by = auth.uid(), cancelled_at = now(), updated_at = now()
     WHERE id = p_id;

    INSERT INTO public.daily_productions (production_date, recipe_code, planned_batches, created_by)
    VALUES (v_run.production_date, v_run.recipe_code, v_run.planned_batches, auth.uid());
END;
$$;

-- Opening / received / used / adjusted / closing per raw material for one day (Bangkok time).
-- Closing is worked back from today's balance, so it always agrees with the inventory page.
CREATE OR REPLACE FUNCTION public.erp_daily_stock_summary(p_date DATE)
RETURNS TABLE (
    item_id UUID, item_code TEXT, item_name TEXT, uom_code TEXT,
    opening NUMERIC, received NUMERIC, used NUMERIC, adjusted NUMERIC, closing NUMERIC, min_stock NUMERIC
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    WITH mv AS (
        SELECT t.item_id, (t.transaction_date AT TIME ZONE 'Asia/Bangkok')::DATE AS d,
               t.transaction_type::TEXT AS type, t.reference_type,
               CASE WHEN t.to_warehouse_id IS NOT NULL THEN t.qty ELSE 0 END
             - CASE WHEN t.from_warehouse_id IS NOT NULL THEN t.qty ELSE 0 END AS net
          FROM public.inventory_transactions t
         WHERE t.transaction_date >= p_date::TIMESTAMP AT TIME ZONE 'Asia/Bangkok'
    ), agg AS (
        SELECT mv.item_id,
               coalesce(sum(net) FILTER (WHERE d > p_date), 0) AS later,
               coalesce(sum(net) FILTER (WHERE d = p_date), 0) AS net_today,
               coalesce(sum(net) FILTER (WHERE d = p_date AND type = 'RECEIVE'
                                           AND reference_type IS DISTINCT FROM 'VOID'), 0) AS received,
               coalesce(-sum(net) FILTER (WHERE d = p_date AND type IN ('PRODUCTION_OUT', 'PRODUCTION_IN')), 0) AS used
          FROM mv GROUP BY mv.item_id
    ), cur AS (
        SELECT soh.item_id, sum(soh.qty_on_hand) AS qty FROM public.stock_on_hand soh GROUP BY soh.item_id
    )
    SELECT i.id, i.code::TEXT, i.name::TEXT, u.code::TEXT,
           coalesce(cur.qty, 0) - coalesce(a.later, 0) - coalesce(a.net_today, 0),
           coalesce(a.received, 0), coalesce(a.used, 0),
           coalesce(a.net_today, 0) - coalesce(a.received, 0) + coalesce(a.used, 0),
           coalesce(cur.qty, 0) - coalesce(a.later, 0),
           coalesce(i.min_stock_qty, 0)
      FROM public.items i
      JOIN public.units_of_measure u ON u.id = coalesce(i.stock_uom_id, i.base_uom_id)
      LEFT JOIN cur ON cur.item_id = i.id
      LEFT JOIN agg a ON a.item_id = i.id
     WHERE i.code LIKE 'RM-%' AND i.is_stock_tracked
       AND (i.is_active OR coalesce(cur.qty, 0) <> 0 OR a.item_id IS NOT NULL)
     ORDER BY i.code
$$;

DO $$
DECLARE
    f TEXT;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'erp_to_stock_qty(NUMERIC, TEXT, TEXT, TEXT, NUMERIC)',
        'erp_active_recipe_id(TEXT)',
        'erp_material_requirements(JSONB)',
        'erp_save_daily_plan(DATE, JSONB)',
        'erp_confirm_daily_production(UUID, NUMERIC, BOOLEAN, TEXT)',
        'erp_cancel_daily_production(UUID)',
        'erp_daily_stock_summary(DATE)'
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
    END LOOP;
END $$;

COMMIT;

-- Let the API see the new tables and functions right away
NOTIFY pgrst, 'reload schema';
