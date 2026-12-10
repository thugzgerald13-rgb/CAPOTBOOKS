-- ============================================================================
-- CAPOTBOOKS — Taxpayer Profile Feature-Gating Migration (Fix 7)
-- Idempotent migration ensuring all 4 taxpayer profile dimensions persist on
-- public.clients and are exposed in developer_list_taxpayer_profiles():
--   1. Taxpayer classification / sub-classification / industry
--   2. VAT / business tax registration & percentage tax rate
--   3. Chosen income tax regime & deduction method
--   4. EOPT Act taxpayer tier & counterparty/workforce settings
--      (category, has_employees, is_top_withholding_agent)
-- ============================================================================

ALTER TABLE IF EXISTS public.clients
  ADD COLUMN IF NOT EXISTS taxpayer_sub_classification text,
  ADD COLUMN IF NOT EXISTS taxpayer_tier text,
  ADD COLUMN IF NOT EXISTS income_tax_regime text,
  ADD COLUMN IF NOT EXISTS deduction_method text,
  ADD COLUMN IF NOT EXISTS percentage_tax_rate numeric,
  ADD COLUMN IF NOT EXISTS additional_bir_forms text[] DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS has_employees boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_top_withholding_agent boolean;

CREATE OR REPLACE FUNCTION public.developer_list_taxpayer_profiles()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_email text;
BEGIN
  v_email := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  IF v_email <> 'thugz.gerald13@gmail.com' THEN
    RAISE EXCEPTION 'Not authorized to view taxpayer profiles';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', c.id, 'user_id', c.user_id, 'owner_email', p.email,
      'owner_name', p.display_name, 'name', c.name,
      'taxpayer_classification', c.taxpayer_classification,
      'taxpayer_sub_classification', c.taxpayer_sub_classification,
      'vat_registration_type', c.vat_registration_type,
      'income_tax_regime', c.income_tax_regime,
      'deduction_method', c.deduction_method,
      'percentage_tax_rate', c.percentage_tax_rate,
      'taxpayer_tier', c.taxpayer_tier,
      'industry', c.industry,
      'category', c.category,
      'has_employees', coalesce(c.has_employees, true),
      'is_top_withholding_agent', c.is_top_withholding_agent
    ) ORDER BY lower(coalesce(p.email, '')), lower(c.name))
    FROM public.clients c
    LEFT JOIN public.profiles p ON p.id = c.user_id
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.developer_list_taxpayer_profiles() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.developer_list_taxpayer_profiles() TO authenticated;
