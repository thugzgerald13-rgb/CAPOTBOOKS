-- ============================================================================
-- loose_leaf_books_mode_edit_support.sql
--
-- Adds per-client Books of Accounts Mode (`books_mode`: 'loose-leaf' | 'cas')
-- and updates `public.prevent_posted_record_mutation()` so that:
--   - Loose-Leaf clients (`books_mode = 'loose-leaf'`, default) can edit
--     non-voided posted records in `sales`, `purchases`, and `journal_vouchers`
--     within unlocked (open) accounting periods, with full audit logging.
--   - CAS / CBA clients (`books_mode = 'cas'`) retain strict BIR Annex B
--     (RMC No. 5-2021) immutability across all posted transaction tables.
--   - Already-voided records and locked periods remain strictly immutable in
--     both modes, and `billing_invoices` / `debit_credit_memos` keep their
--     existing BIR Annex B protection.
--
-- 100% additive & idempotent — safe to run on existing production databases.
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

-- 2. Update BEFORE UPDATE immutability trigger function to honor `books_mode`
CREATE OR REPLACE FUNCTION public.prevent_posted_record_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_old_core JSONB;
  v_new_core JSONB;
  v_books_mode TEXT := 'loose-leaf';
  v_old_date TEXT;
  v_new_date TEXT;
  v_locked BOOLEAN := FALSE;
  v_void_fields TEXT[] := ARRAY['is_voided', 'voided_at', 'voided_by', 'void_reason', 'updated_at', 'status'];
  v_billing_collection_fields TEXT[] := ARRAY[
    'status', 'amount_paid', 'payment_date', 'payment_reference', 'payment_method',
    'payments', 'or_number', 'cr_number', 'ar_number', 'eis_status',
    'eis_unique_id', 'eis_transmitted_at', 'updated_at', 'is_voided',
    'voided_at', 'voided_by', 'void_reason'
  ];
BEGIN
  -- Allow controlled account-deletion or explicit admin migration bypass
  IF coalesce(current_setting('app.account_deletion', true), '') = 'true'
     OR coalesce(current_setting('app.allow_posted_update', true), '') = 'true' THEN
    RETURN NEW;
  END IF;

  -- Never allow mutating an already-voided record (both Loose-Leaf and CAS)
  IF coalesce(OLD.is_voided, FALSE) = TRUE THEN
    RAISE EXCEPTION 'Voided % records are permanently immutable (BIR compliance).', TG_TABLE_NAME;
  END IF;

  -- Allow legitimate soft-void transition when core financial fields remain unchanged
  IF coalesce(OLD.is_voided, FALSE) = FALSE AND coalesce(NEW.is_voided, FALSE) = TRUE THEN
    v_old_core := to_jsonb(OLD) - v_void_fields;
    v_new_core := to_jsonb(NEW) - v_void_fields;
    IF v_old_core = v_new_core THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Soft-voiding % cannot alter posted amounts, dates, or taxpayer fields (BIR compliance).', TG_TABLE_NAME;
  END IF;

  -- Allow payment-collection / EIS-transmission metadata updates on billing_invoices
  -- while keeping invoiced amounts, VAT, TINs, dates, and invoice numbers immutable.
  IF TG_TABLE_NAME = 'billing_invoices' THEN
    v_old_core := to_jsonb(OLD) - v_billing_collection_fields;
    v_new_core := to_jsonb(NEW) - v_billing_collection_fields;
    IF v_old_core = v_new_core THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Loose-Leaf books mode: allow open-period edits on Income (sales),
  -- Expenses (purchases), and Journal Vouchers (journal_vouchers).
  IF TG_TABLE_NAME IN ('sales', 'purchases', 'journal_vouchers') THEN
    SELECT coalesce(c.books_mode, 'loose-leaf')
      INTO v_books_mode
      FROM public.clients c
     WHERE c.id::TEXT = OLD.client_id::TEXT
     LIMIT 1;

    IF coalesce(v_books_mode, 'loose-leaf') = 'loose-leaf' THEN
      -- Enforce server-side accounting period locks if `accounting_period_locks` exists
      IF to_regclass('public.accounting_period_locks') IS NOT NULL THEN
        v_old_date := left(coalesce(to_jsonb(OLD)->>'date', ''), 10);
        v_new_date := left(coalesce(to_jsonb(NEW)->>'date', ''), 10);

        EXECUTE $q$
          SELECT EXISTS (
            SELECT 1
            FROM public.accounting_period_locks apl
            WHERE apl.client_id::TEXT = $1
              AND coalesce(apl.is_locked, TRUE) = TRUE
              AND (
                ($2 <> '' AND $2 >= left(coalesce(apl.period_start::TEXT, ''), 10) AND $2 <= left(coalesce(apl.period_end::TEXT, ''), 10))
                OR
                ($3 <> '' AND $3 >= left(coalesce(apl.period_start::TEXT, ''), 10) AND $3 <= left(coalesce(apl.period_end::TEXT, ''), 10))
              )
          )
        $q$
        INTO v_locked
        USING OLD.client_id::TEXT, v_old_date, v_new_date;

        IF v_locked THEN
          RAISE EXCEPTION 'Editing % is blocked because the transaction date falls within a locked accounting period (RR No. 9-2009).', TG_TABLE_NAME;
        END IF;
      END IF;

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
