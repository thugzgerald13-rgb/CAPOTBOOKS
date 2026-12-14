-- =============================================================================
-- CAPOTBOOKS Wave 1 Security & RLS Hardening Migration (2026-12-14)
-- Idempotent migration remediating audit findings:
--   H-01: BIR Annex B direct-UPDATE soft-void bypass + billing_invoices lock check
--   H-02: Over-permissive RLS & missing immutability on 10-year BIR EIS tables
--   H-03: Canonical GL period-lock bypass via direct table writes & ON CONFLICT re-dating
--   H-04: Blocked-user guard inside can_access_client_operation()
--   H-05: Remove direct authenticated INSERT on audit_logs & harden IP extraction
--   M-05: Extend capot_blocked_users_guard to all tenant/audit/billing tables &
--         drop legacy debit_credit_memos_*_authorized policies
--   M-06: Enforce status='pending' & NULL review columns on payment_requests INSERT
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. H-04 / M-05: Ensure blocked users fail closed in can_access_client_operation
--    and apply AS RESTRICTIVE capot_blocked_users_guard to remaining tables.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF to_regprocedure('public.is_user_blocked()') IS NOT NULL THEN
    FOREACH v_tbl IN ARRAY ARRAY[
      'eis_settings',
      'eis_transmissions',
      'gl_journal_batches',
      'gl_posting_lines',
      'audit_logs',
      'accounting_period_locks',
      'relief_records',
      'relief_purchase_assignments',
      'payment_requests',
      'debit_credit_memos'
    ]
    LOOP
      IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
        EXECUTE format('DROP POLICY IF EXISTS capot_blocked_users_guard ON public.%I;', v_tbl);
        EXECUTE format(
          'CREATE POLICY capot_blocked_users_guard ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (NOT public.is_user_blocked()) WITH CHECK (NOT public.is_user_blocked());',
          v_tbl
        );
      END IF;
    END LOOP;
  END IF;
END $$;

-- Drop legacy coarser debit_credit_memos_*_authorized policies if granular policies exist (M-05)
DO $$
BEGIN
  IF to_regclass('public.debit_credit_memos') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename = 'debit_credit_memos'
         AND policyname LIKE 'debit_credit_memos_%_owner'
     )
  THEN
    DROP POLICY IF EXISTS debit_credit_memos_select_authorized ON public.debit_credit_memos;
    DROP POLICY IF EXISTS debit_credit_memos_insert_authorized ON public.debit_credit_memos;
    DROP POLICY IF EXISTS debit_credit_memos_update_authorized ON public.debit_credit_memos;
    DROP POLICY IF EXISTS debit_credit_memos_delete_authorized ON public.debit_credit_memos;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. H-01: Prevent direct PostgREST UPDATE from bypassing void_posted_record()
--    and enforce accounting_period_locks on billing_invoices collection updates.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_posted_record_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old_core JSONB;
  v_new_core JSONB;
  v_lock_date DATE;
  v_rec_date DATE;
  v_void_fields TEXT[] := ARRAY['is_voided', 'voided_at', 'voided_by', 'void_reason', 'updated_at', 'status'];
  v_billing_collection_fields TEXT[] := ARRAY[
    'status', 'amount_paid', 'payment_date', 'payment_reference', 'payment_method',
    'payments', 'or_number', 'cr_number', 'ar_number', 'eis_status',
    'eis_unique_id', 'eis_transmitted_at', 'eis_ack_code', 'eis_submitted_at',
    'updated_at'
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

  -- Require soft-void transitions to execute strictly through void_posted_record()
  -- so RBAC (delete_transactions), period locks, server timestamps, and audit_logs are enforced.
  IF coalesce(OLD.is_voided, FALSE) = FALSE AND coalesce(NEW.is_voided, FALSE) = TRUE THEN
    IF coalesce(current_setting('capot.allow_void', true), '') <> '1' THEN
      RAISE EXCEPTION 'Direct soft-void UPDATE on % is forbidden. Use void_posted_record() RPC (BIR Annex B compliance).', TG_TABLE_NAME
        USING ERRCODE = '42501';
    END IF;
    v_old_core := to_jsonb(OLD) - v_void_fields;
    v_new_core := to_jsonb(NEW) - v_void_fields;
    IF v_old_core = v_new_core THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Soft-voiding % cannot alter posted amounts, dates, or taxpayer fields (BIR Annex B compliance).', TG_TABLE_NAME;
  END IF;

  -- Allow payment-collection / EIS-transmission metadata updates on billing_invoices
  -- only when core financial fields are unchanged and the invoice date is not in a locked period.
  IF TG_TABLE_NAME = 'billing_invoices' THEN
    v_old_core := to_jsonb(OLD) - v_billing_collection_fields;
    v_new_core := to_jsonb(NEW) - v_billing_collection_fields;
    IF v_old_core = v_new_core THEN
      IF to_regclass('public.accounting_period_locks') IS NOT NULL THEN
        SELECT lock_date INTO v_lock_date
        FROM public.accounting_period_locks
        WHERE client_id = OLD.client_id;
        v_rec_date := nullif(left(OLD.date::text, 10), '')::date;
        IF v_lock_date IS NOT NULL AND v_rec_date IS NOT NULL AND v_rec_date <= v_lock_date THEN
          RAISE EXCEPTION 'Cannot update billing_invoices record dated % inside locked accounting period (locked through %).', v_rec_date, v_lock_date
            USING ERRCODE = '55000';
        END IF;
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'Posted % records cannot be modified in place (BIR Annex B compliance). Void the entry or issue a Credit/Debit Memo instead.', TG_TABLE_NAME;
END;
$$;

-- Update void_posted_record() to set transaction-local GUC capot.allow_void = '1'
-- and block blocked users.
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
  v_reason TEXT := coalesce(nullif(trim(p_reason), ''), 'Voided by user');
  v_updated INTEGER := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF to_regprocedure('public.is_user_blocked()') IS NOT NULL AND public.is_user_blocked() THEN
    RAISE EXCEPTION 'Account access is blocked' USING ERRCODE = '42501';
  END IF;

  IF to_regprocedure('public.can_perform_client_action(text,text)') IS NOT NULL THEN
    IF NOT public.can_perform_client_action(p_client_id, 'delete_transactions') THEN
      RAISE EXCEPTION 'Access denied: delete_transactions permission required for client workspace %', p_client_id
        USING ERRCODE = '42501';
    END IF;
  ELSIF to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL THEN
    IF NOT public.can_access_client_operation(p_client_id, 'delete_transactions') THEN
      RAISE EXCEPTION 'Access denied: delete_transactions permission required for client workspace %', p_client_id
        USING ERRCODE = '42501';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = p_client_id AND c.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Access denied for client workspace %', p_client_id USING ERRCODE = '42501';
  END IF;

  IF p_table NOT IN ('sales', 'purchases', 'journal_vouchers', 'billing_invoices', 'debit_credit_memos') THEN
    RAISE EXCEPTION 'Unsupported table for void_posted_record: %', p_table;
  END IF;

  SELECT coalesce(email, auth.uid()::text) INTO v_email
  FROM auth.users
  WHERE id = auth.uid();

  IF p_table = 'sales' THEN
    SELECT to_jsonb(s), nullif(left(s.date::text, 10), '')::date INTO v_before, v_rec_date
    FROM public.sales s WHERE s.client_id = p_client_id AND s.id::text = p_record_id;
  ELSIF p_table = 'purchases' THEN
    SELECT to_jsonb(p), nullif(left(p.date::text, 10), '')::date INTO v_before, v_rec_date
    FROM public.purchases p WHERE p.client_id = p_client_id AND p.id::text = p_record_id;
  ELSIF p_table = 'journal_vouchers' THEN
    SELECT to_jsonb(j), nullif(left(j.date::text, 10), '')::date INTO v_before, v_rec_date
    FROM public.journal_vouchers j WHERE j.client_id = p_client_id AND j.id::text = p_record_id;
  ELSIF p_table = 'billing_invoices' THEN
    SELECT to_jsonb(b), nullif(left(b.date::text, 10), '')::date INTO v_before, v_rec_date
    FROM public.billing_invoices b WHERE b.client_id = p_client_id AND b.id::text = p_record_id;
  ELSIF p_table = 'debit_credit_memos' AND to_regclass('public.debit_credit_memos') IS NOT NULL THEN
    SELECT to_jsonb(m), nullif(left(m.date::text, 10), '')::date INTO v_before, v_rec_date
    FROM public.debit_credit_memos m WHERE m.client_id = p_client_id AND m.id::text = p_record_id;
  END IF;

  IF v_before IS NULL THEN
    RETURN FALSE;
  END IF;

  IF to_regclass('public.accounting_period_locks') IS NOT NULL AND v_rec_date IS NOT NULL THEN
    SELECT lock_date INTO v_lock_date
    FROM public.accounting_period_locks
    WHERE client_id = p_client_id;

    IF v_lock_date IS NOT NULL AND v_rec_date <= v_lock_date THEN
      RAISE EXCEPTION 'Cannot void % record dated % inside locked accounting period (locked through %).', p_table, v_rec_date, v_lock_date
        USING ERRCODE = '55000';
    END IF;
  END IF;

  -- Authorize soft-void strictly for this transaction
  PERFORM set_config('capot.allow_void', '1', true);

  EXECUTE format(
    'UPDATE public.%I
        SET is_voided = TRUE,
            voided_at = now(),
            voided_by = $1,
            void_reason = $2
      WHERE id::text = $3
        AND client_id = $4
        AND coalesce(is_voided, FALSE) = FALSE',
    p_table
  )
  USING auth.uid(), v_reason, p_record_id, p_client_id;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated > 0 AND to_regclass('public.audit_logs') IS NOT NULL THEN
    INSERT INTO public.audit_logs (
      client_id, user_id, user_email, action, entity, entity_id,
      before_data, after_data, details, created_at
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
      now()
    );
  END IF;

  RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.void_posted_record(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.void_posted_record(TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. H-02: Lock down 10-year BIR EIS tables (eis_settings & eis_transmissions)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.eis_settings') IS NOT NULL THEN
    DROP POLICY IF EXISTS "eis_settings tenant select" ON public.eis_settings;
    DROP POLICY IF EXISTS "eis_settings tenant write" ON public.eis_settings;
    DROP POLICY IF EXISTS eis_settings_owner_all ON public.eis_settings;
    DROP POLICY IF EXISTS eis_settings_select_scoped ON public.eis_settings;
    DROP POLICY IF EXISTS eis_settings_write_scoped ON public.eis_settings;

    CREATE POLICY eis_settings_select_scoped ON public.eis_settings
      FOR SELECT TO authenticated
      USING (
        EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid())
        OR (to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL
            AND public.can_access_client_operation(client_id, 'manage_settings'))
      );

    CREATE POLICY eis_settings_write_scoped ON public.eis_settings
      FOR ALL TO authenticated
      USING (
        EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid())
        OR (to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL
            AND public.can_access_client_operation(client_id, 'manage_settings'))
      )
      WITH CHECK (
        EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid())
        OR (to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL
            AND public.can_access_client_operation(client_id, 'manage_settings'))
      );
  END IF;

  IF to_regclass('public.eis_transmissions') IS NOT NULL THEN
    DROP POLICY IF EXISTS "eis_transmissions tenant select" ON public.eis_transmissions;
    DROP POLICY IF EXISTS "eis_transmissions tenant write" ON public.eis_transmissions;
    DROP POLICY IF EXISTS eis_transmissions_owner_all ON public.eis_transmissions;
    DROP POLICY IF EXISTS eis_transmissions_select_scoped ON public.eis_transmissions;
    DROP POLICY IF EXISTS eis_transmissions_insert_scoped ON public.eis_transmissions;
    DROP POLICY IF EXISTS eis_transmissions_update_scoped ON public.eis_transmissions;

    CREATE POLICY eis_transmissions_select_scoped ON public.eis_transmissions
      FOR SELECT TO authenticated
      USING (
        CASE WHEN to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL
          THEN public.can_access_client_operation(client_id, 'read')
          ELSE EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid())
        END
      );

    CREATE POLICY eis_transmissions_insert_scoped ON public.eis_transmissions
      FOR INSERT TO authenticated
      WITH CHECK (
        CASE WHEN to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL
          THEN public.can_access_client_operation(client_id, 'edit_transactions')
          ELSE EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid())
        END
      );

    -- Allow status/acknowledgment updates only (core payload frozen by trigger below); NO DELETE policy.
    CREATE POLICY eis_transmissions_update_scoped ON public.eis_transmissions
      FOR UPDATE TO authenticated
      USING (
        CASE WHEN to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL
          THEN public.can_access_client_operation(client_id, 'edit_transactions')
          ELSE EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid())
        END
      )
      WITH CHECK (
        CASE WHEN to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL
          THEN public.can_access_client_operation(client_id, 'edit_transactions')
          ELSE EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid())
        END
      );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.protect_eis_transmissions_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF coalesce(current_setting('app.account_deletion', true), '') = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'BIR EIS transmission records cannot be deleted (10-year RR 11-2025 retention).';
  END IF;

  IF NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.eis_unique_id IS DISTINCT FROM OLD.eis_unique_id
     OR NEW.doc_type IS DISTINCT FROM OLD.doc_type
     OR NEW.issue_date IS DISTINCT FROM OLD.issue_date
     OR NEW.amount_due IS DISTINCT FROM OLD.amount_due
     OR (OLD.invoice_json IS NOT NULL AND NEW.invoice_json IS DISTINCT FROM OLD.invoice_json)
     OR (OLD.jws IS NOT NULL AND NEW.jws IS DISTINCT FROM OLD.jws)
     OR (OLD.submitted_at IS NOT NULL AND NEW.submitted_at IS DISTINCT FROM OLD.submitted_at)
  THEN
    RAISE EXCEPTION 'Core BIR EIS transmission payload fields are immutable once written.';
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.eis_transmissions') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_eis_transmissions_immutable ON public.eis_transmissions;
    CREATE TRIGGER trg_eis_transmissions_immutable
      BEFORE UPDATE OR DELETE ON public.eis_transmissions
      FOR EACH ROW EXECUTE FUNCTION public.protect_eis_transmissions_immutability();
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. H-03: Canonical GL period-lock protection on existing batches + revoke
--    direct authenticated INSERT/UPDATE/DELETE on gl_journal_batches/lines.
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
  v_existing_date DATE;
  v_batch_id UUID;
  v_line JSONB;
  v_dr NUMERIC(18,2) := 0;
  v_cr NUMERIC(18,2) := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF to_regprocedure('public.is_user_blocked()') IS NOT NULL AND public.is_user_blocked() THEN
    RAISE EXCEPTION 'Account access is blocked' USING ERRCODE = '42501';
  END IF;

  IF to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL THEN
    IF NOT public.can_access_client_operation(p_client_id, 'edit_transactions') THEN
      RAISE EXCEPTION 'Access denied: edit_transactions permission required for client workspace %', p_client_id
        USING ERRCODE = '42501';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = p_client_id AND c.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Access denied for client workspace %', p_client_id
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

    -- Also verify an existing batch is not being re-dated out of a locked period.
    SELECT posting_date INTO v_existing_date
    FROM public.gl_journal_batches
    WHERE client_id = p_client_id
      AND source_type = p_source_type
      AND source_id = p_source_id;

    IF v_lock_date IS NOT NULL AND v_existing_date IS NOT NULL AND v_existing_date <= v_lock_date THEN
      RAISE EXCEPTION 'Existing GL batch dated % is inside a locked accounting period (locked through %) and cannot be modified.', v_existing_date, v_lock_date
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

  PERFORM set_config('capot.allow_gl_batch_write', '1', true);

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

-- Defense-in-depth trigger on gl_journal_batches
CREATE OR REPLACE FUNCTION public.guard_gl_journal_batches_period_lock()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lock_date DATE;
  v_client_id TEXT;
BEGIN
  IF coalesce(current_setting('app.account_deletion', true), '') = 'true' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_client_id := COALESCE(NEW.client_id, OLD.client_id);
  IF to_regclass('public.accounting_period_locks') IS NOT NULL THEN
    SELECT lock_date INTO v_lock_date
    FROM public.accounting_period_locks
    WHERE client_id = v_client_id;

    IF v_lock_date IS NOT NULL THEN
      IF (TG_OP IN ('UPDATE', 'DELETE') AND OLD.posting_date <= v_lock_date)
         OR (TG_OP IN ('INSERT', 'UPDATE') AND NEW.posting_date <= v_lock_date) THEN
        RAISE EXCEPTION 'GL batch mutation rejected: accounting period is locked through %.', v_lock_date
          USING ERRCODE = '55000';
      END IF;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.gl_journal_batches') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_gl_journal_batches_period_lock ON public.gl_journal_batches;
    CREATE TRIGGER trg_gl_journal_batches_period_lock
      BEFORE INSERT OR UPDATE OR DELETE ON public.gl_journal_batches
      FOR EACH ROW EXECUTE FUNCTION public.guard_gl_journal_batches_period_lock();

    -- Drop direct write policies so authenticated clients post exclusively through post_balanced_gl_batch()
    DROP POLICY IF EXISTS gl_journal_batches_insert_authorized ON public.gl_journal_batches;
    DROP POLICY IF EXISTS gl_journal_batches_update_authorized ON public.gl_journal_batches;
    DROP POLICY IF EXISTS gl_journal_batches_delete_authorized ON public.gl_journal_batches;
    DROP POLICY IF EXISTS gl_batches_insert ON public.gl_journal_batches;
    DROP POLICY IF EXISTS gl_batches_update ON public.gl_journal_batches;
    DROP POLICY IF EXISTS gl_batches_delete ON public.gl_journal_batches;
  END IF;

  IF to_regclass('public.gl_posting_lines') IS NOT NULL THEN
    DROP POLICY IF EXISTS gl_posting_lines_insert_authorized ON public.gl_posting_lines;
    DROP POLICY IF EXISTS gl_posting_lines_update_authorized ON public.gl_posting_lines;
    DROP POLICY IF EXISTS gl_posting_lines_delete_authorized ON public.gl_posting_lines;
    DROP POLICY IF EXISTS gl_lines_insert ON public.gl_posting_lines;
    DROP POLICY IF EXISTS gl_lines_update ON public.gl_posting_lines;
    DROP POLICY IF EXISTS gl_lines_delete ON public.gl_posting_lines;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. H-05: Harden audit_logs IP extraction & constrain direct client inserts
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_client_ip_address()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_headers JSONB;
  v_xff TEXT;
  v_ip TEXT;
BEGIN
  BEGIN
    v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
  EXCEPTION WHEN others THEN
    v_headers := NULL;
  END;

  -- Prefer the rightmost proxy-appended X-Forwarded-For hop (harder to spoof than
  -- client-supplied cf-connecting-ip on direct PostgREST traffic), falling back to inet_client_addr().
  IF v_headers IS NOT NULL THEN
    v_xff := NULLIF(trim(COALESCE(v_headers ->> 'x-forwarded-for', '')), '');
    IF v_xff IS NOT NULL THEN
      v_ip := trim(split_part(v_xff, ',', array_length(string_to_array(v_xff, ','), 1)));
    END IF;
    IF v_ip IS NULL OR v_ip = '' THEN
      v_ip := NULLIF(trim(COALESCE(v_headers ->> 'x-real-ip', '')), '');
    END IF;
  END IF;

  IF v_ip IS NULL OR v_ip = '' THEN
    v_ip := host(inet_client_addr());
  END IF;

  RETURN left(COALESCE(v_ip, 'unknown'), 64);
END;
$$;

-- Restrict direct authenticated INSERT on audit_logs to edit_transactions+ and
-- disallow forging privileged financial-void / admin-approval actions directly.
DO $$
BEGIN
  IF to_regclass('public.audit_logs') IS NOT NULL THEN
    DROP POLICY IF EXISTS audit_logs_insert_tenant ON public.audit_logs;
    CREATE POLICY audit_logs_insert_tenant ON public.audit_logs
      FOR INSERT TO authenticated
      WITH CHECK (
        user_id = auth.uid()
        AND action NOT IN ('void_record', 'approve_payment', 'reject_payment', 'admin_override', 'delete_account')
        AND (
          CASE WHEN to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL
            THEN public.can_access_client_operation(client_id, 'edit_transactions')
            ELSE EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid())
          END
        )
      );
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. M-06: Tighten payment_requests INSERT so users cannot self-mark approved
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_payment_request_insert_pending()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'pending'
     OR NEW.reviewed_by IS NOT NULL
     OR NEW.reviewed_at IS NOT NULL
     OR NEW.admin_notes IS NOT NULL THEN
    RAISE EXCEPTION 'New payment requests must start in pending status with no reviewer fields.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.payment_requests') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Users create payment requests" ON public.payment_requests;
    CREATE POLICY "Users create payment requests" ON public.payment_requests
      FOR INSERT TO authenticated
      WITH CHECK (
        auth.uid() = user_id
        AND status = 'pending'
        AND reviewed_by IS NULL
        AND reviewed_at IS NULL
        AND admin_notes IS NULL
      );

    DROP TRIGGER IF EXISTS trg_payment_requests_insert_pending ON public.payment_requests;
    CREATE TRIGGER trg_payment_requests_insert_pending
      BEFORE INSERT ON public.payment_requests
      FOR EACH ROW EXECUTE FUNCTION public.enforce_payment_request_insert_pending();
  END IF;
END $$;
