-- ============================================================================
-- loose_leaf_books_mode_edit_support.sql
--
-- Adds per-client Books of Accounts Mode (`books_mode`: 'loose-leaf' | 'cas'),
-- updates `public.prevent_posted_record_mutation()` to allow open-period edits
-- on `sales`, `purchases`, and `journal_vouchers` for Loose-Leaf clients, and
-- adds recurring schedule columns to `journal_vouchers` and `purchases`.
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

-- 2. Update BEFORE UPDATE immutability trigger function to honor `books_mode`
CREATE OR REPLACE FUNCTION public.prevent_posted_record_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_old_core JSONB;
  v_new_core JSONB;
  v_books_mode TEXT := 'loose-leaf';
  v_lock_date DATE;
  v_old_date DATE;
  v_new_date DATE;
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
      -- Enforce server-side accounting period lock (`public.accounting_period_locks.lock_date`)
      IF to_regclass('public.accounting_period_locks') IS NOT NULL THEN
        SELECT apl.lock_date
          INTO v_lock_date
          FROM public.accounting_period_locks apl
         WHERE apl.client_id::TEXT = OLD.client_id::TEXT
         LIMIT 1;

        IF v_lock_date IS NOT NULL THEN
          BEGIN
            v_old_date := NULLIF(left(coalesce(to_jsonb(OLD)->>'date', ''), 10), '')::DATE;
          EXCEPTION WHEN OTHERS THEN
            v_old_date := NULL;
          END;

          BEGIN
            v_new_date := NULLIF(left(coalesce(to_jsonb(NEW)->>'date', ''), 10), '')::DATE;
          EXCEPTION WHEN OTHERS THEN
            v_new_date := NULL;
          END;

          IF (v_old_date IS NOT NULL AND v_old_date <= v_lock_date)
             OR (v_new_date IS NOT NULL AND v_new_date <= v_lock_date) THEN
            RAISE EXCEPTION 'Editing % is blocked because the transaction date falls on or before the locked period date (%).', TG_TABLE_NAME, v_lock_date
              USING ERRCODE = '55000';
          END IF;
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
