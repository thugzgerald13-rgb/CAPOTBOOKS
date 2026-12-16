-- ============================================================================
-- loose_leaf_books_mode_edit_support.sql
--
-- Adds per-client Books of Accounts Mode (`books_mode`: 'loose-leaf' | 'cas'),
-- guards `books_mode` changes via a BEFORE UPDATE trigger on `public.clients`,
-- updates `public.prevent_posted_record_mutation()` (SECURITY DEFINER with
-- hardened search_path) to allow open-period edits on `sales`, `purchases`,
-- and `journal_vouchers` for Loose-Leaf clients while enforcing period locks,
-- and adds recurring schedule columns to `journal_vouchers` and `purchases`.
--
-- 100% additive & idempotent — safe to re-run on existing production databases.
-- ============================================================================

-- 1. Add `books_mode` column to `public.clients` (defaults to 'loose-leaf')
ALTER TABLE IF EXISTS public.clients
  ADD COLUMN IF NOT EXISTS books_mode TEXT NOT NULL DEFAULT 'loose-leaf';

DO $$
BEGIN
  IF to_regclass('public.clients') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM pg_constraint
       WHERE conname = 'clients_books_mode_check'
         AND conrelid = 'public.clients'::regclass
     )
  THEN
    ALTER TABLE public.clients
      ADD CONSTRAINT clients_books_mode_check
      CHECK (books_mode IN ('loose-leaf', 'cas'));
  END IF;
END $$;

-- 1b. Guard `public.clients.books_mode` transitions to client owner or privileged server role
CREATE OR REPLACE FUNCTION public.guard_client_books_mode_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.books_mode IS DISTINCT FROM OLD.books_mode THEN
    IF current_user NOT IN ('postgres', 'supabase_admin', 'service_role')
       AND coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
       AND (auth.uid() IS NULL OR OLD.user_id IS DISTINCT FROM auth.uid()) THEN
      RAISE EXCEPTION 'Only the workspace owner may change books_mode (BIR compliance).'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.clients') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM pg_trigger
       WHERE tgname = 'trg_guard_client_books_mode_change'
         AND tgrelid = 'public.clients'::regclass
     )
  THEN
    CREATE TRIGGER trg_guard_client_books_mode_change
      BEFORE UPDATE ON public.clients
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_client_books_mode_change();
  END IF;
END $$;

-- 2. Update BEFORE UPDATE immutability trigger function to honor `books_mode`
CREATE OR REPLACE FUNCTION public.prevent_posted_record_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old_json JSONB := to_jsonb(OLD);
  v_new_json JSONB := to_jsonb(NEW);
  v_old_core JSONB;
  v_new_core JSONB;
  v_old_voided BOOLEAN := coalesce((v_old_json->>'is_voided')::BOOLEAN, FALSE);
  v_new_voided BOOLEAN := coalesce((v_new_json->>'is_voided')::BOOLEAN, FALSE);
  v_old_client_id TEXT := v_old_json->>'client_id';
  v_new_client_id TEXT := v_new_json->>'client_id';
  v_books_mode TEXT := 'cas';
  v_lock_date DATE;
  v_old_date DATE;
  v_new_date DATE;
  v_is_privileged BOOLEAN := (
    current_user IN ('postgres', 'supabase_admin', 'service_role')
    OR coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role'
  );
  v_void_fields TEXT[] := ARRAY['is_voided', 'voided_at', 'voided_by', 'void_reason', 'updated_at', 'status'];
  v_billing_collection_fields TEXT[] := ARRAY[
    'status', 'amount_paid', 'payment_date', 'payment_reference', 'payment_method',
    'payments', 'or_number', 'cr_number', 'ar_number', 'eis_status',
    'eis_unique_id', 'eis_transmitted_at', 'updated_at'
  ];
BEGIN
  -- Allow controlled account-deletion or explicit admin migration bypass ONLY for privileged roles
  IF v_is_privileged AND (
       coalesce(current_setting('app.account_deletion', true), '') = 'true'
       OR coalesce(current_setting('app.allow_posted_update', true), '') = 'true'
     ) THEN
    RETURN NEW;
  END IF;

  -- Never allow reassigning client_id on a posted record
  IF v_new_client_id IS DISTINCT FROM v_old_client_id THEN
    RAISE EXCEPTION 'Cannot reassign client_id on posted % records (BIR compliance).', TG_TABLE_NAME
      USING ERRCODE = '42501';
  END IF;

  -- Never allow mutating an already-voided record (both Loose-Leaf and CAS)
  IF v_old_voided = TRUE THEN
    RAISE EXCEPTION 'Voided % records are permanently immutable (BIR compliance).', TG_TABLE_NAME;
  END IF;

  -- Resolve active accounting period lock once (applies to both soft-voids and Loose-Leaf edits)
  IF v_old_client_id IS NOT NULL AND to_regclass('public.accounting_period_locks') IS NOT NULL THEN
    SELECT MAX(apl.lock_date)
      INTO v_lock_date
      FROM public.accounting_period_locks apl
     WHERE apl.client_id::TEXT = v_old_client_id;
  END IF;

  IF v_lock_date IS NOT NULL AND TG_TABLE_NAME IN ('sales', 'purchases', 'journal_vouchers', 'billing_invoices') THEN
    BEGIN
      v_old_date := NULLIF(left(coalesce(v_old_json->>'date', v_old_json->>'invoice_date', ''), 10), '')::DATE;
    EXCEPTION WHEN OTHERS THEN
      v_old_date := NULL;
    END;

    BEGIN
      v_new_date := NULLIF(left(coalesce(v_new_json->>'date', v_new_json->>'invoice_date', ''), 10), '')::DATE;
    EXCEPTION WHEN OTHERS THEN
      v_new_date := NULL;
    END;

    IF v_old_date IS NULL OR v_new_date IS NULL THEN
      RAISE EXCEPTION 'Mutating % is blocked because a valid transaction date is required while period lock (%) is active.', TG_TABLE_NAME, v_lock_date
        USING ERRCODE = '55000';
    END IF;

    IF v_old_date <= v_lock_date OR v_new_date <= v_lock_date THEN
      RAISE EXCEPTION 'Mutating % is blocked because the transaction date falls on or before the locked period date (%).', TG_TABLE_NAME, v_lock_date
        USING ERRCODE = '55000';
    END IF;
  END IF;

  -- Allow legitimate soft-void transition when core financial fields remain unchanged
  IF v_old_voided = FALSE AND v_new_voided = TRUE THEN
    IF TG_TABLE_NAME = 'billing_invoices' AND coalesce((v_old_json->>'amount_paid')::NUMERIC, 0) > 0 THEN
      RAISE EXCEPTION 'Paid or partially paid billing_invoices cannot be voided; issue a Credit Memo instead (BIR compliance).'
        USING ERRCODE = '55000';
    END IF;

    v_old_core := v_old_json - v_void_fields;
    v_new_core := v_new_json - v_void_fields;
    IF v_old_core = v_new_core THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Soft-voiding % cannot alter posted amounts, dates, or taxpayer fields (BIR compliance).', TG_TABLE_NAME;
  END IF;

  -- Allow payment-collection / EIS-transmission metadata updates on billing_invoices
  -- while keeping invoiced amounts, VAT, TINs, dates, invoice numbers, and void flags immutable.
  IF TG_TABLE_NAME = 'billing_invoices' THEN
    v_old_core := v_old_json - v_billing_collection_fields;
    v_new_core := v_new_json - v_billing_collection_fields;
    IF v_old_core = v_new_core THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Loose-Leaf books mode: allow open-period edits on Income (sales),
  -- Expenses (purchases), and Journal Vouchers (journal_vouchers).
  -- Fail closed to 'cas' if the client row is missing.
  IF TG_TABLE_NAME IN ('sales', 'purchases', 'journal_vouchers') THEN
    SELECT c.books_mode
      INTO v_books_mode
      FROM public.clients c
     WHERE c.id::TEXT = v_old_client_id
     LIMIT 1;

    IF NOT FOUND THEN
      v_books_mode := 'cas';
    END IF;

    IF coalesce(v_books_mode, 'cas') = 'loose-leaf' THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'Posted % records cannot be modified in place (CAS / BIR Annex B compliance). Void the entry or issue a Credit/Debit Memo instead.', TG_TABLE_NAME;
END;
$$;

-- 3. Add recurring metadata columns to `journal_vouchers` and `purchases`
--    (100% additive & idempotent — preserves recurring schedules across reloads/devices)
ALTER TABLE IF EXISTS public.journal_vouchers
  ADD COLUMN IF NOT EXISTS is_recurring BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS recurrence_frequency TEXT,
  ADD COLUMN IF NOT EXISTS next_date DATE,
  ADD COLUMN IF NOT EXISTS parent_voucher_id TEXT;

ALTER TABLE IF EXISTS public.purchases
  ADD COLUMN IF NOT EXISTS is_recurring BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS recurrence_frequency TEXT,
  ADD COLUMN IF NOT EXISTS next_date DATE,
  ADD COLUMN IF NOT EXISTS parent_purchase_id TEXT;

DO $$
BEGIN
  IF to_regclass('public.journal_vouchers') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint
       WHERE conname = 'journal_vouchers_recurrence_frequency_check'
         AND conrelid = 'public.journal_vouchers'::regclass
     )
  THEN
    ALTER TABLE public.journal_vouchers
      ADD CONSTRAINT journal_vouchers_recurrence_frequency_check
      CHECK (recurrence_frequency IS NULL OR recurrence_frequency IN ('weekly', 'monthly', 'quarterly', 'annually'));
  END IF;

  IF to_regclass('public.purchases') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint
       WHERE conname = 'purchases_recurrence_frequency_check'
         AND conrelid = 'public.purchases'::regclass
     )
  THEN
    ALTER TABLE public.purchases
      ADD CONSTRAINT purchases_recurrence_frequency_check
      CHECK (recurrence_frequency IS NULL OR recurrence_frequency IN ('weekly', 'monthly', 'quarterly', 'annually'));
  END IF;
END $$;
