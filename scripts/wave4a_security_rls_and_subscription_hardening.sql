-- ============================================================================
-- CAPOTBOOKS — Wave 4A: Security, RLS & Subscription Hardening Migration
-- ============================================================================
-- Idempotent migration (safe to re-run in Supabase SQL Editor).
--
-- Remediates:
--   1. `alphalist_entries`: Enable RLS, granular RBAC policies, FK to clients,
--      and blocked-user guard.
--   2. Legacy `business_accounts` / `account_membership`: Lock down RLS and
--      revoke PUBLIC/anon execute on legacy UUID-taking RPCs if present.
--   3. `gl_journal_batches` & `gl_posting_lines`: Drop direct-write policies
--      and enforce RPC-only writes via `capot.allow_gl_batch_write = '1'`.
--   4. Blocked-user guard (`capot_blocked_users_guard`): Attach restrictive
--      policy across all tenant tables that were missing it.
--   5. `lock_profile_billing_columns()`: Also lock `blocked`, `blocked_at`,
--      `approved`, and `approved_at` against non-admin self-mutation.
--   6. `enforce_storage_object_quota()`: Fix `account_membership` column check
--      and cap `'receipts'` bucket (5 MB / object, 50 MB / user).
--   7. `used_trial_tins`: Add `is_established` sticky flag + backfill + trigger
--      on client deletion so users cannot wipe transactions to reset trial TINs.
--   8. Accounting Firm Suite (6 tables + `firm_statement_templates`): Split
--      broad `FOR ALL` policies into operation-specific RBAC policies.
--   9. `audit_logs`: Unconditionally overwrite `ip_address` on authenticated
--      inserts and harden `get_client_ip_address()` (`cf-connecting-ip` first).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ALPHALIST_ENTRIES: Enable RLS, Granular Policies, FK & Blocked Guard
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.alphalist_entries') IS NOT NULL THEN
    ALTER TABLE public.alphalist_entries ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.alphalist_entries FORCE ROW LEVEL SECURITY;

    -- Add FK to public.clients(id) NOT VALID so existing rows do not block migration
    -- while all new inserts/updates must reference a real client workspace.
    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'public.alphalist_entries'::regclass
        AND conname = 'alphalist_entries_client_id_fkey'
    ) THEN
      ALTER TABLE public.alphalist_entries
        ADD CONSTRAINT alphalist_entries_client_id_fkey
        FOREIGN KEY (client_id) REFERENCES public.clients(id) ON DELETE CASCADE NOT VALID;
    END IF;

    DROP POLICY IF EXISTS alphalist_entries_select ON public.alphalist_entries;
    DROP POLICY IF EXISTS alphalist_entries_insert ON public.alphalist_entries;
    DROP POLICY IF EXISTS alphalist_entries_update ON public.alphalist_entries;
    DROP POLICY IF EXISTS alphalist_entries_delete ON public.alphalist_entries;

    IF to_regprocedure('public.can_perform_client_action(text,text)') IS NOT NULL THEN
      CREATE POLICY alphalist_entries_select ON public.alphalist_entries
        FOR SELECT TO authenticated
        USING (public.can_perform_client_action(client_id, 'read'));

      CREATE POLICY alphalist_entries_insert ON public.alphalist_entries
        FOR INSERT TO authenticated
        WITH CHECK (public.can_perform_client_action(client_id, 'edit_transactions'));

      CREATE POLICY alphalist_entries_update ON public.alphalist_entries
        FOR UPDATE TO authenticated
        USING (public.can_perform_client_action(client_id, 'edit_transactions'))
        WITH CHECK (public.can_perform_client_action(client_id, 'edit_transactions'));

      CREATE POLICY alphalist_entries_delete ON public.alphalist_entries
        FOR DELETE TO authenticated
        USING (public.can_perform_client_action(client_id, 'delete_transactions'));
    ELSIF to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL THEN
      CREATE POLICY alphalist_entries_select ON public.alphalist_entries
        FOR SELECT TO authenticated
        USING (public.can_access_client_operation(client_id, 'read'));

      CREATE POLICY alphalist_entries_insert ON public.alphalist_entries
        FOR INSERT TO authenticated
        WITH CHECK (public.can_access_client_operation(client_id, 'edit_transactions'));

      CREATE POLICY alphalist_entries_update ON public.alphalist_entries
        FOR UPDATE TO authenticated
        USING (public.can_access_client_operation(client_id, 'edit_transactions'))
        WITH CHECK (public.can_access_client_operation(client_id, 'edit_transactions'));

      CREATE POLICY alphalist_entries_delete ON public.alphalist_entries
        FOR DELETE TO authenticated
        USING (public.can_access_client_operation(client_id, 'delete_transactions'));
    ELSE
      CREATE POLICY alphalist_entries_select ON public.alphalist_entries
        FOR SELECT TO authenticated
        USING (EXISTS (SELECT 1 FROM public.clients c WHERE c.id = alphalist_entries.client_id AND c.user_id = auth.uid()));

      CREATE POLICY alphalist_entries_insert ON public.alphalist_entries
        FOR INSERT TO authenticated
        WITH CHECK (EXISTS (SELECT 1 FROM public.clients c WHERE c.id = alphalist_entries.client_id AND c.user_id = auth.uid()));

      CREATE POLICY alphalist_entries_update ON public.alphalist_entries
        FOR UPDATE TO authenticated
        USING (EXISTS (SELECT 1 FROM public.clients c WHERE c.id = alphalist_entries.client_id AND c.user_id = auth.uid()))
        WITH CHECK (EXISTS (SELECT 1 FROM public.clients c WHERE c.id = alphalist_entries.client_id AND c.user_id = auth.uid()));

      CREATE POLICY alphalist_entries_delete ON public.alphalist_entries
        FOR DELETE TO authenticated
        USING (EXISTS (SELECT 1 FROM public.clients c WHERE c.id = alphalist_entries.client_id AND c.user_id = auth.uid()));
    END IF;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. LEGACY BUSINESS_ACCOUNTS / ACCOUNT_MEMBERSHIP & LEGACY UUID RPC LOCKDOWN
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_proc RECORD;
BEGIN
  IF to_regclass('public.business_accounts') IS NOT NULL THEN
    ALTER TABLE public.business_accounts ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.business_accounts FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON public.business_accounts FROM anon;
  END IF;

  IF to_regclass('public.account_membership') IS NOT NULL THEN
    ALTER TABLE public.account_membership ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.account_membership FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON public.account_membership FROM anon;
  END IF;

  -- Revoke PUBLIC/anon execute on legacy UUID-taking entitlement/membership RPCs if present
  FOR v_proc IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'get_account_entitlements',
        'get_user_entitlements',
        'get_account_permissions',
        'grant_account_module',
        'revoke_account_module'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon;', v_proc.sig);
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 3. GL JOURNAL BATCHES & POSTING LINES: Enforce RPC-Only Balanced Writes
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_gl_rpc_only_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Allow SQL editor / service_role (auth.uid() IS NULL) and trusted GL RPCs
  -- that set `capot.allow_gl_batch_write = '1'` inside the transaction.
  IF auth.uid() IS NULL OR current_setting('capot.allow_gl_batch_write', true) = '1' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Direct writes to % are disabled. Use post_balanced_gl_batch().', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.gl_journal_batches') IS NOT NULL THEN
    DROP POLICY IF EXISTS gl_batches_insert ON public.gl_journal_batches;
    DROP POLICY IF EXISTS gl_batches_update ON public.gl_journal_batches;
    DROP POLICY IF EXISTS gl_batches_delete ON public.gl_journal_batches;
    DROP POLICY IF EXISTS gl_batches_insert_authorized ON public.gl_journal_batches;
    DROP POLICY IF EXISTS gl_batches_update_authorized ON public.gl_journal_batches;
    DROP POLICY IF EXISTS gl_batches_delete_authorized ON public.gl_journal_batches;

    DROP TRIGGER IF EXISTS trg_gl_batches_rpc_only ON public.gl_journal_batches;
    CREATE TRIGGER trg_gl_batches_rpc_only
      BEFORE INSERT OR UPDATE OR DELETE ON public.gl_journal_batches
      FOR EACH ROW EXECUTE FUNCTION public.enforce_gl_rpc_only_writes();
  END IF;

  IF to_regclass('public.gl_posting_lines') IS NOT NULL THEN
    DROP POLICY IF EXISTS gl_lines_insert ON public.gl_posting_lines;
    DROP POLICY IF EXISTS gl_lines_update ON public.gl_posting_lines;
    DROP POLICY IF EXISTS gl_lines_delete ON public.gl_posting_lines;
    DROP POLICY IF EXISTS gl_lines_insert_authorized ON public.gl_posting_lines;
    DROP POLICY IF EXISTS gl_lines_update_authorized ON public.gl_posting_lines;
    DROP POLICY IF EXISTS gl_lines_delete_authorized ON public.gl_posting_lines;

    DROP TRIGGER IF EXISTS trg_gl_lines_rpc_only ON public.gl_posting_lines;
    CREATE TRIGGER trg_gl_lines_rpc_only
      BEFORE INSERT OR UPDATE OR DELETE ON public.gl_posting_lines
      FOR EACH ROW EXECUTE FUNCTION public.enforce_gl_rpc_only_writes();
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. BLOCKED-USER GUARD: Restrictive Policy Across All Tenant Tables
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY[
    'clients',
    'sales',
    'purchases',
    'journal_vouchers',
    'debit_credit_memos',
    'billing_invoices',
    'chart_of_accounts',
    'tin_library',
    'client_files',
    'client_folders',
    'inventory_items',
    'inventory_movements',
    'payroll_employees',
    'payroll_runs',
    'payroll_payslips',
    'payroll_settings',
    'alphalist_entries',
    'gl_journal_batches',
    'gl_posting_lines',
    'accounting_period_locks',
    'firm_client_engagements',
    'firm_tax_workflows',
    'client_period_closes',
    'pbc_requests',
    'bank_reconciliation_states',
    'bank_reconciliation_history',
    'firm_statement_templates',
    'audit_logs'
  ];
BEGIN
  IF to_regprocedure('public.is_user_blocked()') IS NOT NULL THEN
    FOREACH v_tbl IN ARRAY v_tables LOOP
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

-- ----------------------------------------------------------------------------
-- 5. LOCK_PROFILE_BILLING_COLUMNS(): Also Protect blocked / approved Flags
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lock_profile_billing_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_is_admin BOOLEAN := false;
  v_new JSONB := to_jsonb(NEW);
  v_old JSONB := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
BEGIN
  -- Allow SQL editor / service_role / trusted SECURITY DEFINER RPCs
  IF v_uid IS NULL OR current_setting('capot.allow_billing_update', true) = '1' THEN
    RETURN NEW;
  END IF;

  v_is_admin := public.is_developer_or_admin(v_uid);
  IF COALESCE(v_is_admin, false) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.id IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'Cannot create a profile for another user.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.role IS NOT NULL
       OR NEW.trial_started_at IS NOT NULL
       OR NEW.trial_ends_at IS NOT NULL
       OR NEW.active_bundle IS NOT NULL
       OR COALESCE(NEW.workspace_limit, 1) <> 1
       OR COALESCE(NEW.extra_storage_gb, 0) <> 0
       OR NEW.extra_storage_expires_at IS NOT NULL
       OR COALESCE(NEW.subscription_plan, 'free') <> 'free'
       OR COALESCE(NEW.subscription_status, 'active') <> 'active'
       OR NEW.subscription_expires_at IS NOT NULL
       OR NEW.subscription_activated_at IS NOT NULL
       OR COALESCE((v_new ->> 'blocked')::boolean, false) = true
       OR (v_new ->> 'blocked_at') IS NOT NULL
       OR (v_new ->> 'approved_at') IS NOT NULL THEN
      RAISE EXCEPTION 'Billing and privilege fields cannot be set directly on profile creation.'
        USING ERRCODE = '42501';
    END IF;

    IF COALESCE(NEW.user_role, '') <> ''
       AND lower(trim(NEW.user_role)) NOT IN ('owner', 'accountant', 'bookkeeper') THEN
      RAISE EXCEPTION 'Invalid initial account role.'
        USING ERRCODE = '42501';
    END IF;

    NEW.workspace_limit := 1;
    NEW.extra_storage_gb := 0;
    NEW.subscription_plan := 'free';
    NEW.subscription_status := 'active';
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE': block non-admins from mutating billing/admin/moderation fields directly
  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.trial_started_at IS DISTINCT FROM OLD.trial_started_at
     OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
     OR NEW.active_bundle IS DISTINCT FROM OLD.active_bundle
     OR NEW.workspace_limit IS DISTINCT FROM OLD.workspace_limit
     OR NEW.extra_storage_gb IS DISTINCT FROM OLD.extra_storage_gb
     OR NEW.extra_storage_expires_at IS DISTINCT FROM OLD.extra_storage_expires_at
     OR NEW.subscription_plan IS DISTINCT FROM OLD.subscription_plan
     OR NEW.subscription_status IS DISTINCT FROM OLD.subscription_status
     OR NEW.subscription_expires_at IS DISTINCT FROM OLD.subscription_expires_at
     OR NEW.subscription_activated_at IS DISTINCT FROM OLD.subscription_activated_at
     OR (v_new -> 'blocked') IS DISTINCT FROM (v_old -> 'blocked')
     OR (v_new -> 'blocked_at') IS DISTINCT FROM (v_old -> 'blocked_at')
     OR (v_new -> 'approved') IS DISTINCT FROM (v_old -> 'approved')
     OR (v_new -> 'approved_at') IS DISTINCT FROM (v_old -> 'approved_at') THEN
    RAISE EXCEPTION 'Billing, approval, and privilege fields cannot be modified directly.'
      USING ERRCODE = '42501';
  END IF;

  -- Allow choosing user_role ONCE during onboarding (owner/accountant/bookkeeper only), then lock it
  IF COALESCE(OLD.user_role, '') = '' AND COALESCE(NEW.user_role, '') <> '' THEN
    IF lower(trim(NEW.user_role)) NOT IN ('owner', 'accountant', 'bookkeeper') THEN
      RAISE EXCEPTION 'Invalid account role.'
        USING ERRCODE = '42501';
    END IF;
  ELSIF COALESCE(OLD.user_role, '') <> '' AND NEW.user_role IS DISTINCT FROM OLD.user_role THEN
    RAISE EXCEPTION 'Account role cannot be changed after onboarding. Contact support to switch account type.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. ENFORCE_STORAGE_OBJECT_QUOTA(): Cap 'receipts' & Safe Team Member Lookup
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_storage_object_quota()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_owner UUID;
  v_limit_gb INT;
  v_used_bytes BIGINT;
  v_obj_bytes BIGINT;
  v_receipt_used BIGINT;
  v_has_legacy_membership BOOLEAN := false;
BEGIN
  IF v_uid IS NULL OR public.is_developer_or_admin(v_uid) THEN
    RETURN NEW;
  END IF;

  v_obj_bytes := GREATEST(0, COALESCE((NEW.metadata ->> 'size')::bigint, 0));
  IF TG_OP = 'UPDATE' THEN
    v_obj_bytes := GREATEST(0, v_obj_bytes - GREATEST(0, COALESCE((OLD.metadata ->> 'size')::bigint, 0)));
    IF v_obj_bytes = 0 THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Payment proof uploads to 'receipts': enforce 5 MB per object and 50 MB total per user
  IF COALESCE(NEW.bucket_id, '') = 'receipts' THEN
    IF GREATEST(0, COALESCE((NEW.metadata ->> 'size')::bigint, 0)) > (5 * 1024 * 1024) THEN
      RAISE EXCEPTION 'Payment receipt exceeds 5 MB upload limit.'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(SUM(GREATEST(0, COALESCE((o.metadata ->> 'size')::bigint, 0))), 0)
      INTO v_receipt_used
    FROM storage.objects o
    WHERE o.bucket_id = 'receipts'
      AND o.owner = v_uid;

    IF (v_receipt_used + v_obj_bytes) > (50 * 1024 * 1024) THEN
      RAISE EXCEPTION 'Payment receipt storage quota reached (50 MB max). Contact support for assistance.'
        USING ERRCODE = 'P0001';
    END IF;

    RETURN NEW;
  END IF;

  v_owner := public.entitlement_owner(v_uid);
  v_limit_gb := public.get_owner_storage_limit_gb(v_owner);
  IF v_limit_gb IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_limit_gb <= 0 THEN
    RAISE EXCEPTION 'Cloud file & receipt storage requires an active trial or paid plan. Upgrade in Plan & Billing.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Check if legacy account_membership table has owner_user_id/member_user_id columns before querying it
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'account_membership'
      AND column_name = 'owner_user_id'
  ) INTO v_has_legacy_membership;

  IF v_has_legacy_membership THEN
    SELECT COALESCE(SUM(GREATEST(0, COALESCE((o.metadata ->> 'size')::bigint, 0))), 0)
      INTO v_used_bytes
    FROM storage.objects o
    WHERE COALESCE(o.bucket_id, '') <> 'receipts'
      AND (
        o.owner = v_owner
        OR o.owner IN (
          SELECT atl.member_user_id
          FROM public.account_team_links atl
          WHERE atl.owner_user_id = v_owner
            AND lower(COALESCE(atl.status, '')) = 'active'
        )
        OR o.owner IN (
          SELECT am.member_user_id
          FROM public.account_membership am
          WHERE am.owner_user_id = v_owner
            AND COALESCE(am.is_active, true) = true
        )
      );
  ELSE
    SELECT COALESCE(SUM(GREATEST(0, COALESCE((o.metadata ->> 'size')::bigint, 0))), 0)
      INTO v_used_bytes
    FROM storage.objects o
    WHERE COALESCE(o.bucket_id, '') <> 'receipts'
      AND (
        o.owner = v_owner
        OR o.owner IN (
          SELECT atl.member_user_id
          FROM public.account_team_links atl
          WHERE atl.owner_user_id = v_owner
            AND lower(COALESCE(atl.status, '')) = 'active'
        )
      );
  END IF;

  IF (v_used_bytes + v_obj_bytes) > (v_limit_gb::bigint * 1024 * 1024 * 1024) THEN
    RAISE EXCEPTION 'Cloud storage quota exceeded (% GB included). Upgrade your plan or add a +10 GB High-Volume Storage Pack in Plan & Billing.',
      v_limit_gb
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. USED_TRIAL_TINS: Sticky `is_established` Flag Against Delete-to-Reset
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.used_trial_tins') IS NOT NULL THEN
    ALTER TABLE public.used_trial_tins
      ADD COLUMN IF NOT EXISTS is_established BOOLEAN NOT NULL DEFAULT false;

    -- Backfill existing records whose first_user_id already holds a paid plan or >= 5 tx
    UPDATE public.used_trial_tins u
       SET is_established = true
     WHERE u.is_established = false
       AND (
         EXISTS (
           SELECT 1 FROM public.account_modules m
           WHERE m.user_id = u.first_user_id AND m.expires_at > now()
         )
         OR (
           to_regprocedure('public.owner_recorded_tx_count(uuid)') IS NOT NULL
           AND public.owner_recorded_tx_count(u.first_user_id) >= 5
         )
       );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.stamp_used_trial_tin_before_client_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tin TEXT;
BEGIN
  IF to_regclass('public.used_trial_tins') IS NULL THEN
    RETURN OLD;
  END IF;

  v_tin := left(regexp_replace(COALESCE(OLD.tin, ''), '\D', '', 'g'), 9);
  IF length(v_tin) = 9 AND OLD.user_id IS NOT NULL THEN
    IF (
      EXISTS (SELECT 1 FROM public.account_modules m WHERE m.user_id = OLD.user_id AND m.expires_at > now())
      OR (
        to_regprocedure('public.owner_recorded_tx_count(uuid)') IS NOT NULL
        AND public.owner_recorded_tx_count(OLD.user_id) >= 5
      )
    ) THEN
      INSERT INTO public.used_trial_tins (tin_digits, first_user_id, is_established)
      VALUES (v_tin, OLD.user_id, true)
      ON CONFLICT (tin_digits)
      DO UPDATE SET is_established = true;
    END IF;
  END IF;

  RETURN OLD;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.clients') IS NOT NULL AND to_regclass('public.used_trial_tins') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_clients_stamp_trial_tin_on_delete ON public.clients;
    CREATE TRIGGER trg_clients_stamp_trial_tin_on_delete
      BEFORE DELETE ON public.clients
      FOR EACH ROW EXECUTE FUNCTION public.stamp_used_trial_tin_before_client_delete();
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.prevent_trial_tin_farming()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner UUID := COALESCE(NEW.user_id, auth.uid());
  v_tin TEXT;
  v_first_user UUID;
  v_sticky_established BOOLEAN := false;
  v_is_admin BOOLEAN;
  v_owner_role TEXT;
  v_has_paid BOOLEAN;
  v_first_established BOOLEAN;
BEGIN
  IF v_owner IS NULL THEN
    RETURN NEW;
  END IF;

  v_is_admin := public.is_developer_or_admin(v_owner);
  IF COALESCE(v_is_admin, false) THEN
    RETURN NEW;
  END IF;

  SELECT lower(COALESCE(p.user_role, '')) INTO v_owner_role
  FROM public.profiles p WHERE p.id = v_owner;

  v_tin := left(regexp_replace(COALESCE(NEW.tin, ''), '\D', '', 'g'), 9);

  IF length(v_tin) >= 9
     AND (v_tin ~ '^(\d)\1{8}$' OR v_tin IN ('123456789', '987654321', '012345678')) THEN
    IF v_owner_role NOT IN ('accountant', 'bookkeeper') THEN
      RAISE EXCEPTION 'Please enter a valid 9-digit BIR TIN (placeholder TINs such as 000-000-000 or 123-456-789 are not allowed).'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF length(v_tin) < 9 THEN
    RETURN NEW;
  END IF;

  IF v_owner_role IN ('accountant', 'bookkeeper')
     AND EXISTS (
       SELECT 1 FROM public.clients c
       WHERE c.user_id = v_owner AND c.id IS DISTINCT FROM NEW.id
     ) THEN
    RETURN NEW;
  END IF;

  SELECT first_user_id, COALESCE(is_established, false)
    INTO v_first_user, v_sticky_established
  FROM public.used_trial_tins
  WHERE tin_digits = v_tin;

  IF NOT FOUND THEN
    INSERT INTO public.used_trial_tins (tin_digits, first_user_id, is_established)
    VALUES (v_tin, v_owner, false)
    ON CONFLICT (tin_digits) DO NOTHING;
  ELSIF v_first_user IS DISTINCT FROM v_owner THEN
    SELECT v_sticky_established
        OR EXISTS (
             SELECT 1 FROM public.account_modules m
             WHERE m.user_id = v_first_user AND m.expires_at > now()
           )
        OR public.owner_recorded_tx_count(v_first_user) >= 5
      INTO v_first_established;

    IF COALESCE(v_first_established, false) THEN
      -- Persist sticky flag so subsequent deletions cannot reset trial eligibility
      IF NOT v_sticky_established THEN
        UPDATE public.used_trial_tins
           SET is_established = true
         WHERE tin_digits = v_tin;
      END IF;

      SELECT EXISTS (
        SELECT 1 FROM public.account_modules m
        WHERE m.user_id = v_owner AND m.expires_at > now()
      ) INTO v_has_paid;

      IF NOT COALESCE(v_has_paid, false) THEN
        PERFORM set_config('capot.allow_billing_update', '1', true);
        UPDATE public.profiles
           SET trial_ends_at = LEAST(COALESCE(trial_ends_at, now()), now())
         WHERE id = v_owner;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. ACCOUNTING FIRM SUITE: Split Broad FOR ALL Policies into Granular RBAC
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl TEXT;
  v_old_pol TEXT;
  v_firm_tables TEXT[][] := ARRAY[
    ARRAY['firm_client_engagements', 'firm_client_engagements_access'],
    ARRAY['firm_tax_workflows', 'firm_tax_workflows_access'],
    ARRAY['client_period_closes', 'client_period_closes_access'],
    ARRAY['pbc_requests', 'pbc_requests_access'],
    ARRAY['bank_reconciliation_states', 'bank_reconciliation_states_access'],
    ARRAY['bank_reconciliation_history', 'bank_reconciliation_history_access']
  ];
  v_read_expr TEXT;
  v_write_expr TEXT;
  v_del_expr TEXT;
BEGIN
  IF to_regprocedure('public.can_perform_client_action(text,text)') IS NOT NULL THEN
    v_read_expr := 'public.can_perform_client_action(client_id, ''read'')';
    v_write_expr := 'public.can_perform_client_action(client_id, ''edit_transactions'')';
    v_del_expr := 'public.can_perform_client_action(client_id, ''delete_transactions'')';
  ELSIF to_regprocedure('public.can_access_client_operation(text,text)') IS NOT NULL THEN
    v_read_expr := 'public.can_access_client_operation(client_id, ''read'')';
    v_write_expr := 'public.can_access_client_operation(client_id, ''edit_transactions'')';
    v_del_expr := 'public.can_access_client_operation(client_id, ''delete_transactions'')';
  ELSE
    v_read_expr := 'public.can_access_firm_client_data(client_id)';
    v_write_expr := 'public.can_access_firm_client_data(client_id)';
    v_del_expr := 'public.can_access_firm_client_data(client_id)';
  END IF;

  FOR i IN 1 .. array_length(v_firm_tables, 1) LOOP
    v_tbl := v_firm_tables[i][1];
    v_old_pol := v_firm_tables[i][2];
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', v_old_pol, v_tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', v_tbl || '_select', v_tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', v_tbl || '_insert', v_tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', v_tbl || '_update', v_tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', v_tbl || '_delete', v_tbl);

      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (%s);', v_tbl || '_select', v_tbl, v_read_expr);
      EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (%s);', v_tbl || '_insert', v_tbl, v_write_expr);
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s);', v_tbl || '_update', v_tbl, v_write_expr, v_write_expr);
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (%s);', v_tbl || '_delete', v_tbl, v_del_expr);
    END IF;
  END LOOP;

  -- Split firm_statement_templates: active team members may SELECT; only owner (or admin) may write/delete
  IF to_regclass('public.firm_statement_templates') IS NOT NULL THEN
    DROP POLICY IF EXISTS firm_statement_templates_own ON public.firm_statement_templates;
    DROP POLICY IF EXISTS firm_statement_templates_select ON public.firm_statement_templates;
    DROP POLICY IF EXISTS firm_statement_templates_insert ON public.firm_statement_templates;
    DROP POLICY IF EXISTS firm_statement_templates_update ON public.firm_statement_templates;
    DROP POLICY IF EXISTS firm_statement_templates_delete ON public.firm_statement_templates;

    CREATE POLICY firm_statement_templates_select ON public.firm_statement_templates
      FOR SELECT TO authenticated
      USING (
        user_id = auth.uid()
        OR (
          to_regclass('public.account_team_links') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM public.account_team_links l
            WHERE l.owner_user_id = firm_statement_templates.user_id
              AND l.member_user_id = auth.uid()
              AND lower(COALESCE(l.status, '')) = 'active'
          )
        )
      );

    CREATE POLICY firm_statement_templates_insert ON public.firm_statement_templates
      FOR INSERT TO authenticated
      WITH CHECK (user_id = auth.uid());

    CREATE POLICY firm_statement_templates_update ON public.firm_statement_templates
      FOR UPDATE TO authenticated
      USING (user_id = auth.uid())
      WITH CHECK (user_id = auth.uid());

    CREATE POLICY firm_statement_templates_delete ON public.firm_statement_templates
      FOR DELETE TO authenticated
      USING (user_id = auth.uid());
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 9. AUDIT_LOGS: Harden Client IP Extraction & Unconditionally Stamp Server IP
-- ----------------------------------------------------------------------------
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

  IF v_headers IS NOT NULL THEN
    -- Prefer Cloudflare-verified edge IP header when present
    v_ip := NULLIF(trim(COALESCE(v_headers ->> 'cf-connecting-ip', '')), '');
    IF v_ip IS NULL THEN
      v_xff := NULLIF(trim(COALESCE(v_headers ->> 'x-forwarded-for', '')), '');
      IF v_xff IS NOT NULL THEN
        v_ip := trim(split_part(v_xff, ',', array_length(string_to_array(v_xff, ','), 1)));
      END IF;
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

CREATE OR REPLACE FUNCTION public.stamp_audit_log_ip()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Always overwrite client-supplied ip_address for authenticated browser traffic
  IF auth.uid() IS NOT NULL THEN
    NEW.ip_address := public.get_client_ip_address();
  ELSIF COALESCE(trim(NEW.ip_address), '') = '' THEN
    NEW.ip_address := public.get_client_ip_address();
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.audit_logs') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_audit_logs_stamp_ip ON public.audit_logs;
    CREATE TRIGGER trg_audit_logs_stamp_ip
      BEFORE INSERT ON public.audit_logs
      FOR EACH ROW EXECUTE FUNCTION public.stamp_audit_log_ip();
  END IF;
END $$;
