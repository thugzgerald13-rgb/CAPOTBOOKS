-- ============================================================================
-- phase2_bir_annex_b_memos_and_certificates.sql
--
-- Phase 2 BIR Annex B / EOPT (RR No. 7-2024) Schema Extensions for CAPOTBOOKS:
--   1. Adds 5-digit `branch_code` to `public.clients` (default '00000') for
--      BIR VAT REG TIN / NON-VAT REG TIN + 5-digit branch code headers.
--   2. Adds Senior Citizen / PWD compliance fields to `public.billing_invoices`
--      (`customer_classification`, `sc_pwd_id_no`, `sc_pwd_name`, `sc_pwd_discount`).
--   3. Creates (if missing) and extends `public.debit_credit_memos` with
--      customer/memo/VAT columns + RLS policies so both Sales and Purchase
--      Credit/Debit Memos persist cleanly.
--
-- 100% additive & idempotent — safe to run on fresh or existing Supabase DBs.
-- ============================================================================

-- 1. 5-digit Branch Code on clients (BIR RR 7-2024 / Annex B)
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS branch_code TEXT NOT NULL DEFAULT '00000';

-- 2. Senior Citizen / PWD fields on billing_invoices
ALTER TABLE public.billing_invoices
  ADD COLUMN IF NOT EXISTS customer_classification TEXT DEFAULT 'regular',
  ADD COLUMN IF NOT EXISTS sc_pwd_id_no TEXT,
  ADD COLUMN IF NOT EXISTS sc_pwd_name TEXT,
  ADD COLUMN IF NOT EXISTS sc_pwd_discount NUMERIC(18,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'billing_invoices_customer_classification_check'
      AND conrelid = 'public.billing_invoices'::regclass
  ) THEN
    ALTER TABLE public.billing_invoices
      DROP CONSTRAINT billing_invoices_customer_classification_check;
  END IF;

  ALTER TABLE public.billing_invoices
    ADD CONSTRAINT billing_invoices_customer_classification_check
    CHECK (
      customer_classification IS NULL
      OR customer_classification IN (
        'regular', 'senior_citizen', 'pwd',
        'Regular', 'Senior Citizen', 'PWD'
      )
    );
END $$;

-- 3. Create (if missing) & extend debit_credit_memos for Credit/Debit Memos
CREATE TABLE IF NOT EXISTS public.debit_credit_memos (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  type TEXT,
  invoice_id TEXT,
  invoice_number TEXT,
  supplier_name TEXT,
  date DATE,
  amount NUMERIC(18,2),
  reason TEXT,
  memo_no TEXT,
  party_type TEXT NOT NULL DEFAULT 'customer',
  customer_name TEXT,
  customer_tin TEXT,
  customer_address TEXT,
  vat_type TEXT DEFAULT 'VATable',
  net_of_vat NUMERIC(18,2) NOT NULL DEFAULT 0,
  vat_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.debit_credit_memos
  ADD COLUMN IF NOT EXISTS memo_no TEXT,
  ADD COLUMN IF NOT EXISTS party_type TEXT NOT NULL DEFAULT 'customer',
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_tin TEXT,
  ADD COLUMN IF NOT EXISTS customer_address TEXT,
  ADD COLUMN IF NOT EXISTS vat_type TEXT DEFAULT 'VATable',
  ADD COLUMN IF NOT EXISTS net_of_vat NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS vat_amount NUMERIC(18,2) NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_debit_credit_memos_client_id
  ON public.debit_credit_memos (client_id);

CREATE INDEX IF NOT EXISTS idx_debit_credit_memos_invoice_id
  ON public.debit_credit_memos (client_id, invoice_id);

-- 4. Enable Row Level Security & capability-scoped policies on debit_credit_memos (C-04)
ALTER TABLE public.debit_credit_memos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS debit_credit_memos_workspace_access ON public.debit_credit_memos;
DROP POLICY IF EXISTS debit_credit_memos_select_authorized ON public.debit_credit_memos;
DROP POLICY IF EXISTS debit_credit_memos_insert_authorized ON public.debit_credit_memos;
DROP POLICY IF EXISTS debit_credit_memos_update_authorized ON public.debit_credit_memos;
DROP POLICY IF EXISTS debit_credit_memos_delete_authorized ON public.debit_credit_memos;

DO $$
BEGIN
  IF to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL THEN
    EXECUTE $pol$
      CREATE POLICY debit_credit_memos_select_authorized
        ON public.debit_credit_memos FOR SELECT TO authenticated
        USING (public.can_access_client_operation(client_id, 'read'));
      CREATE POLICY debit_credit_memos_insert_authorized
        ON public.debit_credit_memos FOR INSERT TO authenticated
        WITH CHECK (public.can_access_client_operation(client_id, 'edit_transactions'));
      CREATE POLICY debit_credit_memos_update_authorized
        ON public.debit_credit_memos FOR UPDATE TO authenticated
        USING (public.can_access_client_operation(client_id, 'edit_transactions'))
        WITH CHECK (public.can_access_client_operation(client_id, 'edit_transactions'));
      CREATE POLICY debit_credit_memos_delete_authorized
        ON public.debit_credit_memos FOR DELETE TO authenticated
        USING (public.can_access_client_operation(client_id, 'delete_transactions'));
    $pol$;
  ELSE
    EXECUTE $pol$
      CREATE POLICY debit_credit_memos_workspace_access
        ON public.debit_credit_memos
        FOR ALL
        TO authenticated
        USING (
          EXISTS (
            SELECT 1 FROM public.clients c
            WHERE c.id = debit_credit_memos.client_id
              AND c.user_id = auth.uid()
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.clients c
            WHERE c.id = debit_credit_memos.client_id
              AND c.user_id = auth.uid()
          )
        );
    $pol$;
  END IF;
END $$;
