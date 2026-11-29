-- phase3_reporting_dimensions_and_views.sql
-- Phase 3 Reporting & Analytics Upgrade for CAPOTBOOKS:
--   1. client_dimensions      (Branches/Classes & Projects/Jobs catalog per client)
--   2. transaction_dimensions (Links Sales, Purchases, and JVs to Branch & Project tags)
--   3. report_schedules       (Scheduled executive report pack definitions)
--   4. High-speed SQL Views   (Server-side aggregations for 100k+ row scale, security_invoker)
--
-- Safe to run multiple times (idempotent). The frontend works immediately with
-- localStorage fallback even before running this migration.

-- ============================================================================
-- 1. CLIENT DIMENSIONS CATALOG (BRANCHES / CLASSES & PROJECTS / JOBS)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.client_dimensions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  dim_type TEXT NOT NULL CHECK (dim_type IN ('branch', 'project')),
  name TEXT NOT NULL,
  code TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, client_id, dim_type, name)
);

CREATE INDEX IF NOT EXISTS idx_client_dimensions_lookup
  ON public.client_dimensions (user_id, client_id, dim_type);

ALTER TABLE public.client_dimensions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='client_dimensions' AND policyname='client_dimensions_own_all') THEN
    CREATE POLICY client_dimensions_own_all ON public.client_dimensions
      FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;

-- ============================================================================
-- 2. TRANSACTION DIMENSION ASSIGNMENTS (ZERO-RISK LINK TABLE)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.transaction_dimensions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('sales', 'purchases', 'jv')),
  tx_id TEXT NOT NULL,
  branch_tag TEXT DEFAULT '',
  project_tag TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, client_id, tx_type, tx_id)
);

CREATE INDEX IF NOT EXISTS idx_tx_dimensions_client
  ON public.transaction_dimensions (user_id, client_id, tx_type);

CREATE INDEX IF NOT EXISTS idx_tx_dimensions_tags
  ON public.transaction_dimensions (client_id, branch_tag, project_tag);

ALTER TABLE public.transaction_dimensions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='transaction_dimensions' AND policyname='tx_dimensions_own_all') THEN
    CREATE POLICY tx_dimensions_own_all ON public.transaction_dimensions
      FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;

-- ============================================================================
-- 3. SCHEDULED REPORT PACKS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.report_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  name TEXT NOT NULL,
  frequency TEXT NOT NULL CHECK (frequency IN ('weekly', 'monthly', 'quarterly')),
  schedule_day TEXT NOT NULL DEFAULT '1',
  recipients TEXT NOT NULL DEFAULT '',
  report_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_schedules_user_client
  ON public.report_schedules (user_id, client_id, updated_at DESC);

ALTER TABLE public.report_schedules ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='report_schedules' AND policyname='report_schedules_own_all') THEN
    CREATE POLICY report_schedules_own_all ON public.report_schedules
      FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;

-- ============================================================================
-- 4. SERVER-SIDE ANALYTICS VIEWS (100K+ ROW SCALE, RESPECTS RLS)
-- ============================================================================
CREATE OR REPLACE VIEW public.v_monthly_sales_summary
WITH (security_invoker = true) AS
SELECT
  s.client_id,
  LEFT(COALESCE(s.date::text, ''), 7) AS year_month,
  COALESCE(NULLIF(TRIM(s.buyer_name), ''), 'Walk-in / Unspecified') AS buyer_name,
  COALESCE(s.vat_type, 'non-vat') AS vat_type,
  COALESCE(td.branch_tag, '') AS branch_tag,
  COALESCE(td.project_tag, '') AS project_tag,
  COUNT(*) AS tx_count,
  SUM(COALESCE(s.net_of_vat, s.amount, 0)) AS net_sales,
  SUM(COALESCE(s.output_tax, 0)) AS output_vat,
  SUM(COALESCE(s.amount, 0)) AS gross_sales
FROM public.sales s
LEFT JOIN public.transaction_dimensions td
  ON td.client_id = s.client_id::text
  AND td.tx_type = 'sales'
  AND td.tx_id = s.id::text
GROUP BY 1, 2, 3, 4, 5, 6;

CREATE OR REPLACE VIEW public.v_monthly_purchases_summary
WITH (security_invoker = true) AS
SELECT
  p.client_id,
  LEFT(COALESCE(p.date::text, ''), 7) AS year_month,
  COALESCE(NULLIF(TRIM(p.supplier_name), ''), 'Unspecified Supplier') AS supplier_name,
  COALESCE(NULLIF(TRIM(p.account_title), ''), 'Uncategorized Expense') AS account_title,
  COALESCE(p.atc_code, '') AS atc_code,
  COALESCE(td.branch_tag, '') AS branch_tag,
  COALESCE(td.project_tag, '') AS project_tag,
  COUNT(*) AS tx_count,
  SUM(COALESCE(p.input_tax, 0)) AS input_vat,
  SUM(COALESCE(p.wht_amount, 0)) AS wht_amount,
  SUM(COALESCE(p.amount, 0)) AS gross_amount
FROM public.purchases p
LEFT JOIN public.transaction_dimensions td
  ON td.client_id = p.client_id::text
  AND td.tx_type = 'purchases'
  AND td.tx_id = p.id::text
GROUP BY 1, 2, 3, 4, 5, 6, 7;

CREATE OR REPLACE VIEW public.v_branch_pnl_summary
WITH (security_invoker = true) AS
SELECT
  client_id,
  COALESCE(NULLIF(TRIM(branch_tag), ''), 'Unassigned') AS branch_tag,
  SUM(revenue) AS total_revenue,
  SUM(expenses) AS total_expenses,
  SUM(revenue - expenses) AS net_profit
FROM (
  SELECT
    s.client_id::text AS client_id,
    td.branch_tag,
    COALESCE(s.net_of_vat, s.amount, 0) AS revenue,
    0::numeric AS expenses
  FROM public.sales s
  LEFT JOIN public.transaction_dimensions td
    ON td.client_id = s.client_id::text AND td.tx_type = 'sales' AND td.tx_id = s.id::text
  UNION ALL
  SELECT
    p.client_id::text AS client_id,
    td.branch_tag,
    0::numeric AS revenue,
    GREATEST(0, COALESCE(p.amount, 0) - COALESCE(p.input_tax, 0)) AS expenses
  FROM public.purchases p
  LEFT JOIN public.transaction_dimensions td
    ON td.client_id = p.client_id::text AND td.tx_type = 'purchases' AND td.tx_id = p.id::text
) combined
GROUP BY 1, 2;

CREATE OR REPLACE VIEW public.v_project_profitability_summary
WITH (security_invoker = true) AS
SELECT
  client_id,
  COALESCE(NULLIF(TRIM(project_tag), ''), 'Unassigned') AS project_tag,
  SUM(revenue) AS total_revenue,
  SUM(expenses) AS total_expenses,
  SUM(revenue - expenses) AS net_profit
FROM (
  SELECT
    s.client_id::text AS client_id,
    td.project_tag,
    COALESCE(s.net_of_vat, s.amount, 0) AS revenue,
    0::numeric AS expenses
  FROM public.sales s
  LEFT JOIN public.transaction_dimensions td
    ON td.client_id = s.client_id::text AND td.tx_type = 'sales' AND td.tx_id = s.id::text
  UNION ALL
  SELECT
    p.client_id::text AS client_id,
    td.project_tag,
    0::numeric AS revenue,
    GREATEST(0, COALESCE(p.amount, 0) - COALESCE(p.input_tax, 0)) AS expenses
  FROM public.purchases p
  LEFT JOIN public.transaction_dimensions td
    ON td.client_id = p.client_id::text AND td.tx_type = 'purchases' AND td.tx_id = p.id::text
) combined
GROUP BY 1, 2;
