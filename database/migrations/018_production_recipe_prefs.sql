-- 018_production_recipe_prefs.sql
-- Which flavours show on the daily production plan, and in what order.
-- Shared by the whole team. A recipe without a row is shown after the arranged ones.
--
-- Run the whole file at once in the SQL Editor. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS public.production_recipe_prefs (
    recipe_code VARCHAR(50) PRIMARY KEY,
    sort_order INT NOT NULL,
    is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by UUID DEFAULT auth.uid(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.production_recipe_prefs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ERP read" ON public.production_recipe_prefs;
CREATE POLICY "ERP read" ON public.production_recipe_prefs FOR SELECT TO authenticated
    USING ((SELECT public.erp_is_member()));
DROP POLICY IF EXISTS "ERP insert" ON public.production_recipe_prefs;
CREATE POLICY "ERP insert" ON public.production_recipe_prefs FOR INSERT TO authenticated
    WITH CHECK ((SELECT public.erp_can_edit(ARRAY['production'])));
DROP POLICY IF EXISTS "ERP update" ON public.production_recipe_prefs;
CREATE POLICY "ERP update" ON public.production_recipe_prefs FOR UPDATE TO authenticated
    USING ((SELECT public.erp_can_edit(ARRAY['production'])))
    WITH CHECK ((SELECT public.erp_can_edit(ARRAY['production'])));

REVOKE ALL ON public.production_recipe_prefs FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.production_recipe_prefs TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
