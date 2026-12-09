-- ============================================================================
-- phase1_bir_annex_b_hardening.sql
--
-- Phase 1 BIR Annex B (RMC No. 5-2021) Security, Immutability & Serial
-- Numbering Hardening for CAPOTBOOKS (PostgreSQL / Supabase).
--
-- 100% additive & idempotent — safe to run on existing production databases.
--
-- What this migration enforces:
--   1. Tenant-scoped helper `public.can_access_client_workspace(p_client_id)`
--      supporting both client owners and active team members.
--   2. Closes cross-tenant RLS leaks on `public.audit_logs` and
--      `public.accounting_period_locks`, and adds `ip_address` to `audit_logs`.
--   3. Adds tenant ownership check inside `SECURITY DEFINER` RPC
--      `public.post_balanced_gl_batch(...)`.
--   4. Adds BIR Annex B soft-void columns (`is_voided`, `voided_at`,
--      `voided_by`, `void_reason`) + `BEFORE DELETE` immutability triggers on
--      `sales`, `purchases`, `journal_vouchers`, and `billing_invoices`, plus
--      atomic `public.void_posted_record(...)` RPC that voids and logs to
--      `public.audit_logs`.
--   5. Adds server-side gapless 6-digit zero-padded serial number generator
--      (`public.document_sequences` + `public.next_document_serial(...)`).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tenant Workspace Access Helper (Owner + Active Team Member)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_perform_client_action(
  p_client_id TEXT,
  p_permission TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR p_client_id IS NULL OR trim(p_client_id) = '' THEN
    RETURN FALSE;
  END IF;

  IF to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL THEN
    RETURN public.can_access_client_operation(p_client_id, p_permission);
  END IF;

  -- Fail-closed fallback before client_specific_permissions.sql is installed: owner only
  RETURN EXISTS (
    SELECT 1
    FROM public.clients c
    WHERE c.id = p_client_id
      AND c.user_id = auth.uid()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.can_perform_client_action(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_perform_client_action(TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.can_access_client_workspace(p_client_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN public.can_perform_client_action(p_client_id, 'read');
END;
$$;

REVOKE ALL ON FUNCTION public.can_access_client_workspace(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_access_client_workspace(TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Harden `audit_logs` (ip_address + Strict Tenant RLS + Immutability)
-- ---------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.audit_logs
  ADD COLUMN IF NOT EXISTS ip_address TEXT;

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND coalesce(current_setting('app.account_deletion', true), '') = 'true'
     AND NEW.user_id     IS NULL
     AND NEW.id          IS NOT DISTINCT FROM OLD.id
     AND NEW.client_id   IS NOT DISTINCT FROM OLD.client_id
     AND NEW.user_email  IS NOT DISTINCT FROM OLD.user_email
     AND NEW.action      IS NOT DISTINCT FROM OLD.action
     AND NEW.entity      IS NOT DISTINCT FROM OLD.entity
     AND NEW.entity_id   IS NOT DISTINCT FROM OLD.entity_id
     AND NEW.before_data IS NOT DISTINCT FROM OLD.before_data
     AND NEW.after_data  IS NOT DISTINCT FROM OLD.after_data
     AND NEW.details     IS NOT DISTINCT FROM OLD.details
     AND NEW.ip_address  IS NOT DISTINCT FROM OLD.ip_address
     AND NEW.created_at  IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'audit_logs is append-only and cannot be modified or deleted (BIR CAS compliance).';
END;
$$;

DROP POLICY IF EXISTS "audit_logs_select_authenticated" ON public.audit_logs;
DROP POLICY IF EXISTS "audit_logs_insert_authenticated" ON public.audit_logs;
DROP POLICY IF EXISTS "audit_logs_select_tenant" ON public.audit_logs;
DROP POLICY IF EXISTS "audit_logs_insert_tenant" ON public.audit_logs;

CREATE POLICY "audit_logs_select_tenant"
  ON public.audit_logs
  FOR SELECT
  TO authenticated
  USING (
    (client_id IS NOT NULL AND public.can_perform_client_action(client_id, 'read'))
    OR (client_id IS NULL AND user_id = auth.uid())
  );

CREATE POLICY "audit_logs_insert_tenant"
  ON public.audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND (client_id IS NULL OR public.can_perform_client_action(client_id, 'read'))
  );

-- ---------------------------------------------------------------------------
-- 3. Harden `accounting_period_locks` RLS (Strict Tenant & Capability Isolation)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "period_locks_select_authenticated" ON public.accounting_period_locks;
DROP POLICY IF EXISTS "period_locks_upsert_authenticated" ON public.accounting_period_locks;
DROP POLICY IF EXISTS "period_locks_select_tenant" ON public.accounting_period_locks;
DROP POLICY IF EXISTS "period_locks_write_tenant" ON public.accounting_period_locks;
DROP POLICY IF EXISTS "period_locks_insert_tenant" ON public.accounting_period_locks;
DROP POLICY IF EXISTS "period_locks_update_tenant" ON public.accounting_period_locks;
DROP POLICY IF EXISTS "period_locks_delete_tenant" ON public.accounting_period_locks;

CREATE POLICY "period_locks_select_tenant"
  ON public.accounting_period_locks
  FOR SELECT
  TO authenticated
  USING (public.can_perform_client_action(client_id, 'read'));

CREATE POLICY "period_locks_insert_tenant"
  ON public.accounting_period_locks
  FOR INSERT
  TO authenticated
  WITH CHECK (public.can_perform_client_action(client_id, 'lock_period'));

CREATE POLICY "period_locks_update_tenant"
  ON public.accounting_period_locks
  FOR UPDATE
  TO authenticated
  USING (public.can_perform_client_action(client_id, 'lock_period'))
  WITH CHECK (public.can_perform_client_action(client_id, 'lock_period'));

CREATE POLICY "period_locks_delete_tenant"
  ON public.accounting_period_locks
  FOR DELETE
  TO authenticated
  USING (public.can_perform_client_action(client_id, 'lock_period'));

-- ---------------------------------------------------------------------------
-- 4. Harden `post_balanced_gl_batch` SECURITY DEFINER Authorization
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.post_balanced_gl_batch(
  p_client_id TEXT,
  p_source_type TEXT,
  p_source_id TEXT,
  p_posting_date DATE,
  p_reference TEXT,
  p_memo TEXT,
  p_lines JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lock_date DATE;
  v_batch_id UUID;
  v_line JSONB;
  v_dr NUMERIC(18,2) := 0;
  v_cr NUMERIC(18,2) := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.can_perform_client_action(p_client_id, 'edit_transactions') THEN
    RAISE EXCEPTION 'Access denied: edit_transactions permission required for client workspace %', p_client_id
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.accounting_period_locks') IS NOT NULL THEN
    SELECT lock_date INTO v_lock_date
    FROM public.accounting_period_locks
    WHERE client_id = p_client_id;

    IF v_lock_date IS NOT NULL AND p_posting_date <= v_lock_date THEN
      RAISE EXCEPTION 'Accounting period is locked on or before %. Unlock the period before posting.', v_lock_date
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) < 2 THEN
    RAISE EXCEPTION 'A balanced GL batch requires at least 2 posting lines.';
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_dr := v_dr + COALESCE((v_line ->> 'debit')::NUMERIC(18,2), 0);
    v_cr := v_cr + COALESCE((v_line ->> 'credit')::NUMERIC(18,2), 0);
  END LOOP;

  IF ABS(v_dr - v_cr) >= 0.01 OR v_dr <= 0 THEN
    RAISE EXCEPTION 'Unbalanced GL batch rejected: Debits (%) <> Credits (%)', v_dr, v_cr
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.gl_journal_batches (
    client_id, source_type, source_id, posting_date, reference, memo, created_by, updated_at
  )
  VALUES (
    p_client_id, p_source_type, p_source_id, p_posting_date, p_reference, p_memo, auth.uid(), now()
  )
  ON CONFLICT (client_id, source_type, source_id)
  DO UPDATE SET
    posting_date = EXCLUDED.posting_date,
    reference = EXCLUDED.reference,
    memo = EXCLUDED.memo,
    updated_at = now()
  RETURNING id INTO v_batch_id;

  DELETE FROM public.gl_posting_lines WHERE batch_id = v_batch_id;

  INSERT INTO public.gl_posting_lines (
    batch_id, client_id, account_id, debit, credit, party_type, party_name, particulars
  )
  SELECT
    v_batch_id,
    p_client_id,
    trim(line ->> 'account_id'),
    COALESCE((line ->> 'debit')::NUMERIC(18,2), 0),
    COALESCE((line ->> 'credit')::NUMERIC(18,2), 0),
    NULLIF(trim(COALESCE(line ->> 'party_type', '')), ''),
    NULLIF(trim(COALESCE(line ->> 'party_name', '')), ''),
    NULLIF(trim(COALESCE(line ->> 'particulars', '')), '')
  FROM jsonb_array_elements(p_lines) AS line;

  RETURN v_batch_id;
END;
$$;

REVOKE ALL ON FUNCTION public.post_balanced_gl_batch(TEXT, TEXT, TEXT, DATE, TEXT, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.post_balanced_gl_batch(TEXT, TEXT, TEXT, DATE, TEXT, TEXT, JSONB) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. BIR Annex B Soft-Void Columns & Hard-Delete Prevention Triggers
-- ---------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.sales
  ADD COLUMN IF NOT EXISTS is_voided BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS void_reason TEXT;

ALTER TABLE IF EXISTS public.purchases
  ADD COLUMN IF NOT EXISTS is_voided BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS void_reason TEXT;

ALTER TABLE IF EXISTS public.journal_vouchers
  ADD COLUMN IF NOT EXISTS is_voided BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS void_reason TEXT;

ALTER TABLE IF EXISTS public.billing_invoices
  ADD COLUMN IF NOT EXISTS is_voided BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS void_reason TEXT;

CREATE OR REPLACE FUNCTION public.prevent_posted_record_hard_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  -- Allow cascade deletion only during authorized permanent account/client removal.
  IF coalesce(current_setting('app.account_deletion', true), '') = 'true' THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'BIR Annex B compliance: hard DELETE on % is blocked. Void the record via void_posted_record() instead.', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS trg_sales_no_hard_delete ON public.sales;
CREATE TRIGGER trg_sales_no_hard_delete
  BEFORE DELETE ON public.sales
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_posted_record_hard_delete();

DROP TRIGGER IF EXISTS trg_purchases_no_hard_delete ON public.purchases;
CREATE TRIGGER trg_purchases_no_hard_delete
  BEFORE DELETE ON public.purchases
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_posted_record_hard_delete();

DROP TRIGGER IF EXISTS trg_journal_vouchers_no_hard_delete ON public.journal_vouchers;
CREATE TRIGGER trg_journal_vouchers_no_hard_delete
  BEFORE DELETE ON public.journal_vouchers
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_posted_record_hard_delete();

DROP TRIGGER IF EXISTS trg_billing_invoices_no_hard_delete ON public.billing_invoices;
CREATE TRIGGER trg_billing_invoices_no_hard_delete
  BEFORE DELETE ON public.billing_invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_posted_record_hard_delete();

-- Atomic Void RPC (enforces tenant access, period lock, soft-void, & audit log)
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
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.can_perform_client_action(p_client_id, 'delete_transactions') THEN
    RAISE EXCEPTION 'Access denied: delete_transactions permission required for client workspace %', p_client_id
      USING ERRCODE = '42501';
  END IF;

  IF p_table NOT IN ('sales', 'purchases', 'journal_vouchers', 'billing_invoices') THEN
    RAISE EXCEPTION 'Unsupported table for void_posted_record: %', p_table;
  END IF;

  SELECT COALESCE(email, auth.uid()::TEXT) INTO v_email
  FROM auth.users
  WHERE id = auth.uid();

  IF p_table = 'sales' THEN
    SELECT to_jsonb(s), s.date INTO v_before, v_rec_date
    FROM public.sales s
    WHERE s.client_id = p_client_id AND s.id = p_record_id;
  ELSIF p_table = 'purchases' THEN
    SELECT to_jsonb(p), p.date INTO v_before, v_rec_date
    FROM public.purchases p
    WHERE p.client_id = p_client_id AND p.id = p_record_id;
  ELSIF p_table = 'journal_vouchers' THEN
    SELECT to_jsonb(jv), jv.date INTO v_before, v_rec_date
    FROM public.journal_vouchers jv
    WHERE jv.client_id = p_client_id AND jv.id = p_record_id;
  ELSIF p_table = 'billing_invoices' THEN
    SELECT to_jsonb(bi), bi.date INTO v_before, v_rec_date
    FROM public.billing_invoices bi
    WHERE bi.client_id = p_client_id AND bi.id = p_record_id;
  END IF;

  IF v_before IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Enforce server-side period lock before voiding
  IF v_rec_date IS NOT NULL AND to_regclass('public.accounting_period_locks') IS NOT NULL THEN
    SELECT lock_date INTO v_lock_date
    FROM public.accounting_period_locks
    WHERE client_id = p_client_id;

    IF v_lock_date IS NOT NULL AND v_rec_date <= v_lock_date THEN
      RAISE EXCEPTION 'Cannot void record dated %: accounting period is locked on or before %.', v_rec_date, v_lock_date
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF p_table = 'sales' THEN
    UPDATE public.sales
    SET is_voided = TRUE, voided_at = now(), voided_by = auth.uid(), void_reason = v_reason, updated_at = now()
    WHERE client_id = p_client_id AND id = p_record_id;
  ELSIF p_table = 'purchases' THEN
    UPDATE public.purchases
    SET is_voided = TRUE, voided_at = now(), voided_by = auth.uid(), void_reason = v_reason, updated_at = now()
    WHERE client_id = p_client_id AND id = p_record_id;
  ELSIF p_table = 'journal_vouchers' THEN
    UPDATE public.journal_vouchers
    SET is_voided = TRUE, voided_at = now(), voided_by = auth.uid(), void_reason = v_reason, updated_at = now()
    WHERE client_id = p_client_id AND id = p_record_id;
  ELSIF p_table = 'billing_invoices' THEN
    UPDATE public.billing_invoices
    SET is_voided = TRUE, status = 'Void', voided_at = now(), voided_by = auth.uid(), void_reason = v_reason, updated_at = now()
    WHERE client_id = p_client_id AND id = p_record_id;
  END IF;

  IF to_regclass('public.audit_logs') IS NOT NULL THEN
    INSERT INTO public.audit_logs (
      client_id, user_id, user_email, action, entity, entity_id, before_data, after_data, details
    )
    VALUES (
      p_client_id,
      auth.uid(),
      COALESCE(v_email, 'authenticated'),
      'VOID',
      p_table,
      p_record_id,
      v_before,
      jsonb_build_object('is_voided', true, 'void_reason', v_reason, 'voided_at', now()),
      format('Voided %s record %s: %s', p_table, p_record_id, v_reason)
    );
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.void_posted_record(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.void_posted_record(TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 6. Server-Side Gapless 6-Digit Zero-Padded Document Serial Sequences
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.document_sequences (
  client_id TEXT NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL,
  fiscal_year INTEGER NOT NULL,
  last_number BIGINT NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, doc_type, fiscal_year)
);

ALTER TABLE public.document_sequences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "document_sequences_select_tenant" ON public.document_sequences;
CREATE POLICY "document_sequences_select_tenant"
  ON public.document_sequences
  FOR SELECT
  TO authenticated
  USING (public.can_perform_client_action(client_id, 'read'));

CREATE OR REPLACE FUNCTION public.next_document_serial(
  p_client_id TEXT,
  p_doc_type TEXT,
  p_prefix TEXT DEFAULT NULL,
  p_year INTEGER DEFAULT EXTRACT(YEAR FROM now())::INTEGER,
  p_min_digits INTEGER DEFAULT 6
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_doc_type TEXT := upper(trim(COALESCE(p_doc_type, '')));
  v_prefix TEXT := upper(trim(COALESCE(NULLIF(p_prefix, ''), v_doc_type)));
  v_year INTEGER := COALESCE(p_year, EXTRACT(YEAR FROM now())::INTEGER);
  v_digits INTEGER := GREATEST(COALESCE(p_min_digits, 6), 6);
  v_next BIGINT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.can_perform_client_action(p_client_id, 'edit_transactions') THEN
    RAISE EXCEPTION 'Access denied: edit_transactions permission required for client workspace %', p_client_id
      USING ERRCODE = '42501';
  END IF;

  IF v_doc_type = '' THEN
    RAISE EXCEPTION 'p_doc_type is required (e.g., SI, JV, CV, CM, DM)';
  END IF;

  INSERT INTO public.document_sequences (client_id, doc_type, fiscal_year, last_number, updated_at)
  VALUES (p_client_id, v_doc_type, v_year, 1, now())
  ON CONFLICT (client_id, doc_type, fiscal_year)
  DO UPDATE SET
    last_number = public.document_sequences.last_number + 1,
    updated_at = now()
  RETURNING last_number INTO v_next;

  RETURN format('%s-%s-%s', v_prefix, v_year, lpad(v_next::TEXT, v_digits, '0'));
END;
$$;

REVOKE ALL ON FUNCTION public.next_document_serial(TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.next_document_serial(TEXT, TEXT, TEXT, INTEGER, INTEGER) TO authenticated;

NOTIFY pgrst, 'reload schema';
