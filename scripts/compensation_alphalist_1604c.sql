-- ============================================================================
-- CAPOTBOOKS: 1604-C Monthly Compensation Alphalist & BIR Form 2316 Storage
-- Idempotent migration (safe to re-run in Supabase SQL Editor).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.client_compensation_alphalist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL,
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
CREATE POLICY "client_comp_alphalist_select"
  ON public.client_compensation_alphalist
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = client_compensation_alphalist.client_id
        AND (
          c.user_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.team_members tm
            WHERE tm.owner_id = c.user_id AND tm.member_user_id = auth.uid()
          )
        )
    )
  );

DROP POLICY IF EXISTS "client_comp_alphalist_insert" ON public.client_compensation_alphalist;
CREATE POLICY "client_comp_alphalist_insert"
  ON public.client_compensation_alphalist
  FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = client_compensation_alphalist.client_id
        AND (
          c.user_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.team_members tm
            WHERE tm.owner_id = c.user_id AND tm.member_user_id = auth.uid()
          )
        )
    )
  );

DROP POLICY IF EXISTS "client_comp_alphalist_update" ON public.client_compensation_alphalist;
CREATE POLICY "client_comp_alphalist_update"
  ON public.client_compensation_alphalist
  FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = client_compensation_alphalist.client_id
        AND (
          c.user_id = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.team_members tm
            WHERE tm.owner_id = c.user_id AND tm.member_user_id = auth.uid()
          )
        )
    )
  );

DROP POLICY IF EXISTS "client_comp_alphalist_delete" ON public.client_compensation_alphalist;
CREATE POLICY "client_comp_alphalist_delete"
  ON public.client_compensation_alphalist
  FOR DELETE
  USING (
    EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = client_compensation_alphalist.client_id
        AND c.user_id = auth.uid()
    )
  );
