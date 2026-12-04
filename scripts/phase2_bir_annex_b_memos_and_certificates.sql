-- ============================================================================
-- phase2_bir_annex_b_memos_and_certificates.sql
--
-- Phase 2 BIR Annex B / EOPT (RR No. 7-2024) Schema Extensions for CAPOTBOOKS:
--   1. Adds 5-digit `branch_code` to `public.clients` (default '00000') for
--      BIR VAT REG TIN / NON-VAT REG TIN + 5-digit branch code headers.
--   2. Adds Senior Citizen / PWD compliance fields to `public.billing_invoices`
--      (`customer_classification`, `sc_pwd_id_no`, `sc_pwd_name`, `sc_pwd_discount`).
--   3. Extends `public.debit_credit_memos` with customer/memo/VAT columns so
--      both Sales Credit/Debit Memos and Purchase Memos persist cleanly.
--
-- 100% additive & idempotent — safe to run on existing production databases.
-- ============================================================================

-- 1. 5-digit Branch Code on clients (BIR RR 7-2024 / Annex B)
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS branch_code TEXT NOT NULL DEFAULT '00000';

-- 2. Senior Citizen / PWD fields on billing_invoices
ALTER TABLE public.billing_invoices
  ADD COLUMN IF NOT EXISTS customer_classification TEXT DEFAULT 'Regular',
  ADD COLUMN IF NOT EXISTS sc_pwd_id_no TEXT,
  ADD COLUMN IF NOT EXISTS sc_pwd_name TEXT,
  ADD COLUMN IF NOT EXISTS sc_pwd_discount NUMERIC(18,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'billing_invoices_customer_classification_check'
      AND conrelid = 'public.billing_invoices'::regclass
  ) THEN
    ALTER TABLE public.billing_invoices
      ADD CONSTRAINT billing_invoices_customer_classification_check
      CHECK (customer_classification IS NULL OR customer_classification IN ('Regular', 'Senior Citizen', 'PWD'));
  END IF;
END $$;

-- 3. Extend debit_credit_memos for customer & VAT-compliant Credit/Debit Memos
ALTER TABLE public.debit_credit_memos
  ADD COLUMN IF NOT EXISTS memo_no TEXT,
  ADD COLUMN IF NOT EXISTS party_type TEXT NOT NULL DEFAULT 'customer',
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_tin TEXT,
  ADD COLUMN IF NOT EXISTS customer_address TEXT,
  ADD COLUMN IF NOT EXISTS vat_type TEXT DEFAULT 'VATable',
  ADD COLUMN IF NOT EXISTS net_of_vat NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS vat_amount NUMERIC(18,2) NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_debit_credit_memos_invoice_id
  ON public.debit_credit_memos (client_id, invoice_id);
