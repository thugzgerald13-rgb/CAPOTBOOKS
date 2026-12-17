-- Developer-only taxpayer profile controls for every client workspace (4-axis matrix).
-- Idempotent migration: run in Supabase SQL Editor.

ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS taxpayer_sub_classification text,
  ADD COLUMN IF NOT EXISTS taxpayer_tier text,
  ADD COLUMN IF NOT EXISTS income_tax_regime text,
  ADD COLUMN IF NOT EXISTS deduction_method text,
  ADD COLUMN IF NOT EXISTS percentage_tax_rate numeric,
  ADD COLUMN IF NOT EXISTS category text DEFAULT 'private',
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
      'id', c.id,
      'user_id', c.user_id,
      'owner_email', p.email,
      'owner_name', p.display_name,
      'name', c.name,
      'taxpayer_classification', c.taxpayer_classification,
      'taxpayer_sub_classification', c.taxpayer_sub_classification,
      'vat_registration_type', c.vat_registration_type,
      'income_tax_regime', c.income_tax_regime,
      'deduction_method', c.deduction_method,
      'percentage_tax_rate', c.percentage_tax_rate,
      'taxpayer_tier', c.taxpayer_tier,
      'industry', c.industry,
      'category', coalesce(c.category, 'private'),
      'has_employees', coalesce(c.has_employees, true),
      'is_top_withholding_agent', coalesce(c.is_top_withholding_agent, false)
    ) ORDER BY lower(coalesce(p.email, '')), lower(c.name))
    FROM public.clients c
    LEFT JOIN public.profiles p ON p.id = c.user_id
  ), '[]'::jsonb);
END;
$$;

DROP FUNCTION IF EXISTS public.developer_update_taxpayer_profile(text,text,text,text,text,text,numeric,text,text);

CREATE OR REPLACE FUNCTION public.developer_update_taxpayer_profile(
  p_client_id text,
  p_taxpayer_classification text,
  p_taxpayer_sub_classification text,
  p_vat_registration_type text,
  p_income_tax_regime text,
  p_deduction_method text,
  p_percentage_tax_rate numeric,
  p_taxpayer_tier text,
  p_industry text,
  p_category text DEFAULT NULL,
  p_has_employees boolean DEFAULT NULL,
  p_is_top_withholding_agent boolean DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_email text;
BEGIN
  v_email := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  IF v_email <> 'thugz.gerald13@gmail.com' THEN
    RAISE EXCEPTION 'Not authorized to update taxpayer profiles';
  END IF;
  IF p_client_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id = p_client_id) THEN
    RAISE EXCEPTION 'Client workspace not found';
  END IF;
  IF p_taxpayer_classification NOT IN ('Individual', 'Non-Individual') THEN
    RAISE EXCEPTION 'Invalid taxpayer classification';
  END IF;
  IF p_vat_registration_type NOT IN ('vat', 'non-vat', 'exempt', 'zero-rated') THEN
    RAISE EXCEPTION 'Invalid VAT/business tax registration type';
  END IF;
  IF p_taxpayer_tier NOT IN ('micro', 'small', 'medium', 'large') THEN
    RAISE EXCEPTION 'Invalid taxpayer tier';
  END IF;
  IF p_industry NOT IN ('retail', 'general-services', 'manufacturing', 'construction') THEN
    RAISE EXCEPTION 'Invalid industry';
  END IF;
  IF p_percentage_tax_rate IS NOT NULL AND (p_percentage_tax_rate < 0 OR p_percentage_tax_rate > 1) THEN
    RAISE EXCEPTION 'Percentage tax rate must be between 0 and 1';
  END IF;
  IF p_category IS NOT NULL AND lower(trim(p_category)) NOT IN ('private', 'government') THEN
    RAISE EXCEPTION 'Invalid counterparty category';
  END IF;

  UPDATE public.clients SET
    taxpayer_classification = p_taxpayer_classification,
    taxpayer_sub_classification = nullif(p_taxpayer_sub_classification, ''),
    vat_registration_type = p_vat_registration_type,
    income_tax_regime = nullif(p_income_tax_regime, ''),
    deduction_method = nullif(p_deduction_method, ''),
    percentage_tax_rate = p_percentage_tax_rate,
    taxpayer_tier = p_taxpayer_tier,
    industry = p_industry,
    category = coalesce(nullif(lower(trim(p_category)), ''), category, 'private'),
    has_employees = coalesce(p_has_employees, has_employees, true),
    is_top_withholding_agent = coalesce(p_is_top_withholding_agent, is_top_withholding_agent, false),
    updated_at = now()
  WHERE id = p_client_id;
END;
$$;

REVOKE ALL ON FUNCTION public.developer_list_taxpayer_profiles() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.developer_update_taxpayer_profile(text,text,text,text,text,text,numeric,text,text,text,boolean,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.developer_list_taxpayer_profiles() TO authenticated;
GRANT EXECUTE ON FUNCTION public.developer_update_taxpayer_profile(text,text,text,text,text,text,numeric,text,text,text,boolean,boolean) TO authenticated;
