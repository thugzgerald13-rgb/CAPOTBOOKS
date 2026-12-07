-- ============================================================================
-- CAPOTBOOKS: 1604-C Monthly Compensation Alphalist & BIR Form 2316 Storage
-- Idempotent migration (safe to re-run in Supabase SQL Editor).
-- Uses CAPOTBOOKS' built-in public.is_client_owner(client_id) RLS helper.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.client_compensation_alphalist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  tax_year integer NOT NULL CHECK (tax_year >= 2000 AND tax_year <= 2100),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT client_compensation_alphalist_client_year_key UNIQUE (client_id, tax_year)
);

CREATE INDEX IF NOT EXISTS idx_client_comp_alphalist_client_year
  ON public.client_compensation_alphalist (client_id, tax_year);

ALTER TABLE public.client_compensation_alphalist ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "client_comp_alphalist_select" ON public.client_compensation_alphalist;
DROP POLICY IF EXISTS "client_comp_alphalist_insert" ON public.client_compensation_alphalist;
DROP POLICY IF EXISTS "client_comp_alphalist_update" ON public.client_compensation_alphalist;
DROP POLICY IF EXISTS "client_comp_alphalist_delete" ON public.client_compensation_alphalist;
DROP POLICY IF EXISTS "client_comp_alphalist_tenant_select" ON public.client_compensation_alphalist;
DROP POLICY IF EXISTS "client_comp_alphalist_tenant_write" ON public.client_compensation_alphalist;

CREATE POLICY "client_comp_alphalist_tenant_select"
  ON public.client_compensation_alphalist
  FOR SELECT
  USING (public.is_client_owner(client_id));

CREATE POLICY "client_comp_alphalist_tenant_write"
  ON public.client_compensation_alphalist
  FOR ALL
  USING (public.is_client_owner(client_id))
  WITH CHECK (public.is_client_owner(client_id));
