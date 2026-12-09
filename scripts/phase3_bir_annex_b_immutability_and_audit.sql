-- ============================================================================
-- phase3_bir_annex_b_immutability_and_audit.sql
--
-- Phase 3 BIR Annex B (RMC No. 5-2021) Immutability, Soft-Void Memos &
-- Server-Side Audit IP Stamping for CAPOTBOOKS (PostgreSQL / Supabase).
--
-- 100% additive & idempotent — safe to run on existing production databases.
--
-- What this migration enforces:
-- 1. Ensures `debit_credit_memos` has soft-void columns (`is_voided`,
--    `voided_at`, `voided_by`, `void_reason`) and a `BEFORE DELETE`
--    immutability trigger matching sales/purchases/JVs/billing invoices.
-- 2. Adds `BEFORE UPDATE` immutability triggers (`prevent_posted_record_mutation`)
--    on `sales`, `purchases`, `journal_vouchers`, `billing_invoices`, and
--    `debit_credit_memos` so posted financial figures, dates, TINs, and serial
--    numbers cannot be silently overwritten in place (while still permitting
--    soft-void transitions and invoice payment-collection/status updates).
-- 3. Extends `public.void_posted_record(...)` to support `debit_credit_memos`.
-- 4. Adds `public.get_client_ip_address()` RPC and `BEFORE INSERT` trigger on
--    `public.audit_logs` so `ip_address` is automatically stamped server-side
--    from PostgREST request headers (`cf-connecting-ip`, `x-forwarded-for`,
--    `x-real-ip`) or `inet_client_addr()` whenever blank/NULL.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Ensure soft-void columns & BEFORE DELETE trigger on `debit_credit_memos`
-- ---------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.debit_credit_memos
  ADD COLUMN IF NOT EXISTS is_voided BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS voided_by UUID,
  ADD COLUMN IF NOT EXISTS void_reason TEXT;

CREATE OR REPLACE FUNCTION public.prevent_posted_record_hard_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF coalesce(current_setting('app.account_deletion', true), '') = 'true' THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'Hard deletion of posted % records is prohibited (BIR Annex B compliance). Use void_posted_record() instead.', TG_TABLE_NAME;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.debit_credit_memos') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_debit_credit_memos_no_hard_delete ON public.debit_credit_memos;
    CREATE TRIGGER trg_debit_credit_memos_no_hard_delete
      BEFORE DELETE ON public.debit_credit_memos
      FOR EACH ROW
      EXECUTE FUNCTION public.prevent_posted_record_hard_delete();
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. BEFORE UPDATE immutability trigger on posted transaction tables
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_posted_record_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_old_core JSONB;
  v_new_core JSONB;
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

  -- Never allow mutating an already-voided record
  IF coalesce(OLD.is_voided, FALSE) = TRUE THEN
    RAISE EXCEPTION 'Voided % records are permanently immutable (BIR Annex B compliance).', TG_TABLE_NAME;
  END IF;

  -- Allow legitimate soft-void transition when core financial fields remain unchanged
  IF coalesce(OLD.is_voided, FALSE) = FALSE AND coalesce(NEW.is_voided, FALSE) = TRUE THEN
    v_old_core := to_jsonb(OLD) - v_void_fields;
    v_new_core := to_jsonb(NEW) - v_void_fields;
    IF v_old_core = v_new_core THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Soft-voiding % cannot alter posted amounts, dates, or taxpayer fields (BIR Annex B compliance).', TG_TABLE_NAME;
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

  RAISE EXCEPTION 'Posted % records cannot be modified in place (BIR Annex B compliance). Void the entry or issue a Credit/Debit Memo instead.', TG_TABLE_NAME;
END;
$$;

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['sales', 'purchases', 'journal_vouchers', 'billing_invoices', 'debit_credit_memos']
  LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_no_posted_mutation ON public.%I;', v_tbl, v_tbl);
      EXECUTE format(
        'CREATE TRIGGER trg_%I_no_posted_mutation BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.prevent_posted_record_mutation();',
        v_tbl, v_tbl
      );
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Extend `public.void_posted_record(...)` to support `debit_credit_memos`
--    Preserves Phase 1 exact signature (p_table, p_client_id, p_record_id, p_reason)
--    and RETURNS BOOLEAN so existing callers and Supabase migrations stay 100% compatible.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.void_posted_record(
  p_table TEXT,
  p_client_id TEXT,
  p_record_id TEXT,
  p_reason TEXT DEFAULT 'Voided by user'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lock_date DATE;
  v_rec_date DATE;
  v_before JSONB;
  v_email TEXT;
  v_reason TEXT := COALESCE(NULLIF(trim(p_reason), ''), 'Voided by user');
  v_updated INTEGER := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL THEN
    IF NOT public.can_access_client_operation(p_client_id, 'delete_transactions') THEN
      RAISE EXCEPTION 'Access denied: delete_transactions permission required for client workspace %', p_client_id
        USING ERRCODE = '42501';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = p_client_id AND c.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Access denied for client workspace %', p_client_id
      USING ERRCODE = '42501';
  END IF;

  IF p_table NOT IN ('sales', 'purchases', 'journal_vouchers', 'billing_invoices', 'debit_credit_memos') THEN
    RAISE EXCEPTION 'Unsupported table for void_posted_record: %', p_table;
  END IF;

  SELECT COALESCE(email, auth.uid()::TEXT) INTO v_email
  FROM auth.users
  WHERE id = auth.uid();

  IF p_table = 'sales' THEN
    SELECT to_jsonb(s), NULLIF(left(s.date::text, 10), '')::date INTO v_before, v_rec_date
    FROM public.sales s
    WHERE s.client_id = p_client_id AND s.id::text = p_record_id;
  ELSIF p_table = 'purchases' THEN
    SELECT to_jsonb(p), NULLIF(left(p.date::text, 10), '')::date INTO v_before, v_rec_date
    FROM public.purchases p
    WHERE p.client_id = p_client_id AND p.id::text = p_record_id;
  ELSIF p_table = 'journal_vouchers' THEN
    SELECT to_jsonb(j), NULLIF(left(j.date::text, 10), '')::date INTO v_before, v_rec_date
    FROM public.journal_vouchers j
    WHERE j.client_id = p_client_id AND j.id::text = p_record_id;
  ELSIF p_table = 'billing_invoices' THEN
    SELECT to_jsonb(b), NULLIF(left(b.date::text, 10), '')::date INTO v_before, v_rec_date
    FROM public.billing_invoices b
    WHERE b.client_id = p_client_id AND b.id::text = p_record_id;
  ELSIF p_table = 'debit_credit_memos' THEN
    SELECT to_jsonb(m), NULLIF(left(m.date::text, 10), '')::date INTO v_before, v_rec_date
    FROM public.debit_credit_memos m
    WHERE m.client_id = p_client_id AND m.id::text = p_record_id;
  END IF;

  IF v_before IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Respect accounting period lock if configured
  IF to_regclass('public.accounting_period_locks') IS NOT NULL AND v_rec_date IS NOT NULL THEN
    SELECT lock_date INTO v_lock_date
    FROM public.accounting_period_locks
    WHERE client_id = p_client_id;

    IF v_lock_date IS NOT NULL AND v_rec_date <= v_lock_date THEN
      RAISE EXCEPTION 'Cannot void % record dated % inside locked accounting period (locked through %).', p_table, v_rec_date, v_lock_date;
    END IF;
  END IF;

  IF p_table = 'debit_credit_memos' THEN
    UPDATE public.debit_credit_memos
       SET is_voided = TRUE,
           voided_at = NOW(),
           voided_by = auth.uid(),
           void_reason = v_reason,
           status = 'Voided'
     WHERE id::text = p_record_id
       AND client_id = p_client_id
       AND coalesce(is_voided, FALSE) = FALSE;
  ELSE
    EXECUTE format(
      'UPDATE public.%I
          SET is_voided = TRUE,
              voided_at = NOW(),
              voided_by = $1,
              void_reason = $2
        WHERE id::text = $3
          AND client_id = $4
          AND coalesce(is_voided, FALSE) = FALSE',
      p_table
    )
    USING auth.uid(), v_reason, p_record_id, p_client_id;
  END IF;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated > 0 AND to_regclass('public.audit_logs') IS NOT NULL THEN
    INSERT INTO public.audit_logs (
      client_id, user_id, user_email, action, entity, entity_id,
      before_data, after_data, details, ip_address, created_at
    ) VALUES (
      p_client_id,
      auth.uid(),
      v_email,
      'void_record',
      p_table,
      p_record_id,
      v_before,
      jsonb_build_object('is_voided', true, 'void_reason', v_reason),
      format('Voided %s #%s: %s', p_table, p_record_id, v_reason),
      public.get_client_ip_address(),
      NOW()
    );
  END IF;

  RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.void_posted_record(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.void_posted_record(TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. Server-side client IP helper + automatic `audit_logs.ip_address` trigger
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_client_ip_address();
CREATE OR REPLACE FUNCTION public.get_client_ip_address()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_headers JSONB;
  v_raw TEXT;
BEGIN
  BEGIN
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  EXCEPTION WHEN OTHERS THEN
    v_headers := NULL;
  END;

  IF v_headers IS NOT NULL THEN
    v_raw := coalesce(
      nullif(trim(v_headers->>'cf-connecting-ip'), ''),
      nullif(trim(split_part(coalesce(v_headers->>'x-forwarded-for', ''), ',', 1)), ''),
      nullif(trim(v_headers->>'x-real-ip'), '')
    );
    IF v_raw IS NOT NULL THEN
      RETURN v_raw;
    END IF;
  END IF;

  RETURN coalesce(inet_client_addr()::text, 'unknown');
END;
$$;

REVOKE ALL ON FUNCTION public.get_client_ip_address() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_client_ip_address() TO authenticated;

CREATE OR REPLACE FUNCTION public.stamp_audit_log_ip()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.ip_address IS NULL OR trim(NEW.ip_address) = '' THEN
    NEW.ip_address := public.get_client_ip_address();
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.audit_logs') IS NOT NULL THEN
    ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS ip_address TEXT;
    DROP TRIGGER IF EXISTS trg_audit_logs_stamp_ip ON public.audit_logs;
    CREATE TRIGGER trg_audit_logs_stamp_ip
      BEFORE INSERT ON public.audit_logs
      FOR EACH ROW
      EXECUTE FUNCTION public.stamp_audit_log_ip();
  END IF;
END $$;
