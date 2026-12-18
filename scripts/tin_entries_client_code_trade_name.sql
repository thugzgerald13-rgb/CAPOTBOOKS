-- Add Client ID (client_code) and Business Trade Name (trade_name) columns to tin_entries.
-- Note: tin_entries.client_id is the workspace/tenant FK, so external Customer/Supplier Client ID uses client_code.
ALTER TABLE public.tin_entries
  ADD COLUMN IF NOT EXISTS client_code TEXT,
  ADD COLUMN IF NOT EXISTS trade_name TEXT;

CREATE INDEX IF NOT EXISTS idx_tin_entries_client_code
  ON public.tin_entries (client_id, party_type, client_code)
  WHERE client_code IS NOT NULL;
