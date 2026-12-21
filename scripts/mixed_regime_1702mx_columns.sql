-- Add optional 1702-MX tax regime bucket tagging ('regular' | 'exempt' | 'special_gie')
-- to sales and purchases for Non-Profit Mixed and PEZA/SBMA/Ecozone corporations.
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS tax_regime_bucket TEXT;

ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS tax_regime_bucket TEXT;
