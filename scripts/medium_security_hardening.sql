-- ============================================================================
-- CAPOTBOOKS — Medium-severity hardening (M-01, M-02, M-03). Idempotent.
-- Run AFTER scripts/security_and_loophole_hardening.sql in the Supabase SQL Editor.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- M-01: Trial TIN squatting / placeholder-TIN farming
--   * Placeholder TINs are never burned and never match.
--   * A TIN only "counts" as used if its first claimant genuinely used the
--     product (>= 5 recorded sales/purchases) or holds an active paid module.
--     A throw-away account that merely typed a competitor's TIN can no longer
--     expire the real taxpayer's trial.
-- ----------------------------------------------------------------------------
create or replace function public.owner_recorded_tx_count(p_owner uuid)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_n integer := 0;
  v_part integer;
  v_tbl text;
begin
  if p_owner is null then return 0; end if;
  foreach v_tbl in array array['sales', 'purchases'] loop
    if to_regclass('public.' || v_tbl) is not null then
      execute format(
        'select count(*) from public.%I t join public.clients c on c.id = t.client_id::text where c.user_id = $1',
        v_tbl) into v_part using p_owner;
      v_n := v_n + coalesce(v_part, 0);
    end if;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.owner_recorded_tx_count(uuid) from public;

create or replace function public.prevent_trial_tin_farming()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := coalesce(new.user_id, auth.uid());
  v_tin text;
  v_first_user uuid;
  v_is_admin boolean;
  v_has_paid boolean;
  v_first_established boolean;
begin
  if v_owner is null then
    return new;
  end if;

  v_tin := left(regexp_replace(coalesce(new.tin, ''), '\D', '', 'g'), 9);
  if length(v_tin) < 9
     or v_tin ~ '^(\d)\1{8}$'
     or v_tin in ('123456789', '987654321', '012345678') then
    return new;
  end if;

  select (role = 'admin') into v_is_admin from public.profiles where id = v_owner;
  if coalesce(v_is_admin, false) then
    return new;
  end if;

  select first_user_id into v_first_user
  from public.used_trial_tins
  where tin_digits = v_tin;

  if not found then
    insert into public.used_trial_tins (tin_digits, first_user_id)
    values (v_tin, v_owner)
    on conflict (tin_digits) do nothing;
  elsif v_first_user is distinct from v_owner then
    select exists (
      select 1 from public.account_modules m
      where m.user_id = v_first_user and m.expires_at > now()
    ) or public.owner_recorded_tx_count(v_first_user) >= 5
      into v_first_established;

    if coalesce(v_first_established, false) then
      select exists (
        select 1 from public.account_modules m
        where m.user_id = v_owner and m.expires_at > now()
      ) into v_has_paid;

      if not v_has_paid then
        perform set_config('capot.allow_billing_update', '1', true);
        update public.profiles
           set trial_ends_at = least(coalesce(trial_ends_at, now()), now())
         where id = v_owner;
      end if;
    end if;
  end if;

  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- M-02: Server-side pooled storage quota (app_files + sales/purchases attachments)
-- ----------------------------------------------------------------------------
create or replace function public.owner_used_storage_bytes(p_owner uuid)
returns bigint
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_total bigint := 0;
  v_part bigint;
begin
  if p_owner is null then return 0; end if;
  if to_regclass('public.app_files') is not null then
    select coalesce(sum(f.size), 0)::bigint into v_part
    from public.app_files f join public.clients c on c.id = f.client_id::text
    where c.user_id = p_owner;
    v_total := v_total + coalesce(v_part, 0);
  end if;
  if to_regclass('public.sales') is not null then
    select coalesce(sum(s.attachment_size), 0)::bigint into v_part
    from public.sales s join public.clients c on c.id = s.client_id::text
    where c.user_id = p_owner;
    v_total := v_total + coalesce(v_part, 0);
  end if;
  if to_regclass('public.purchases') is not null then
    select coalesce(sum(s.attachment_size), 0)::bigint into v_part
    from public.purchases s join public.clients c on c.id = s.client_id::text
    where c.user_id = p_owner;
    v_total := v_total + coalesce(v_part, 0);
  end if;
  return v_total;
end;
$$;
revoke all on function public.owner_used_storage_bytes(uuid) from public;

create or replace function public.enforce_storage_quota()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_new_size bigint;
  v_old_size bigint := 0;
  v_limit_gb numeric;
  v_ent jsonb;
begin
  if v_uid is null or coalesce(current_setting('app.account_deletion', true), '') = 'true' then
    return new;
  end if;

  if tg_table_name = 'app_files' then
    v_new_size := coalesce(new.size, 0);
    if tg_op = 'UPDATE' then v_old_size := coalesce(old.size, 0); end if;
  else
    v_new_size := coalesce(new.attachment_size, 0);
    if tg_op = 'UPDATE' then v_old_size := coalesce(old.attachment_size, 0); end if;
  end if;

  if v_new_size < 0 then
    raise exception 'Invalid file size.' using errcode = 'P0001';
  end if;
  if v_new_size <= v_old_size then
    return new;
  end if;

  select c.user_id into v_owner from public.clients c where c.id = new.client_id::text;
  if v_owner is null then
    return new;
  end if;

  if exists (select 1 from public.profiles where id = v_uid and role = 'admin') then
    return new;
  end if;

  v_ent := public.get_my_entitlements();
  -- get_my_entitlements() resolves the caller's entitlement owner; for staff acting on an
  -- owner's workspace it already returns the owner's pooled limit.
  if v_ent ? 'storage_limit_gb' and (v_ent->'storage_limit_gb') = 'null'::jsonb then
    return new;
  end if;
  v_limit_gb := coalesce((v_ent->>'storage_limit_gb')::numeric, 2);

  if public.owner_used_storage_bytes(v_owner) + (v_new_size - v_old_size) > v_limit_gb * 1073741824 then
    raise exception 'Storage quota exceeded for your plan. Add a +10 GB Storage Pack in Plan & Billing.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array['app_files', 'sales', 'purchases'] loop
    if to_regclass('public.' || v_tbl) is not null then
      execute format('drop trigger if exists trg_enforce_storage_quota on public.%I', v_tbl);
      execute format(
        'create trigger trg_enforce_storage_quota before insert or update on public.%I for each row execute function public.enforce_storage_quota()',
        v_tbl);
    end if;
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- M-03a: Immutability for posted JV lines and system-generated journal entries
-- ----------------------------------------------------------------------------
create or replace function public.prevent_posted_child_mutation()
returns trigger
language plpgsql
as $$
declare
  v_parent_exists boolean := false;
begin
  if coalesce(current_setting('app.account_deletion', true), '') = 'true'
     or coalesce(current_setting('app.allow_posted_update', true), '') = 'true' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_table_name = 'journal_voucher_lines' then
    select exists (select 1 from public.journal_vouchers j where j.id = old.journal_voucher_id and j.client_id = old.client_id)
      into v_parent_exists;
    -- Cascade deletes (parent already removed) are allowed.
    if tg_op = 'DELETE' and not v_parent_exists then
      return old;
    end if;
    if tg_op = 'UPDATE'
       and old.account_id is not distinct from new.account_id
       and old.debit = new.debit and old.credit = new.credit
       and old.journal_voucher_id = new.journal_voucher_id then
      return new;
    end if;
    raise exception 'Posted journal voucher lines are immutable (BIR Annex B). Void the voucher and re-enter it.';
  end if;

  if tg_table_name = 'journal_entries' and coalesce(old.auto, false) then
    if tg_op = 'UPDATE'
       and old."values" = new."values" and old.total_debit is not distinct from new.total_debit
       and old.total_credit is not distinct from new.total_credit
       and old.entry_date is not distinct from new.entry_date then
      return new;
    end if;
    raise exception 'System-generated journal entries are immutable (BIR Annex B). Void the source record instead.';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

do $$
begin
  if to_regclass('public.journal_voucher_lines') is not null then
    drop trigger if exists trg_jv_lines_immutable on public.journal_voucher_lines;
    create trigger trg_jv_lines_immutable before update or delete on public.journal_voucher_lines
      for each row execute function public.prevent_posted_child_mutation();
  end if;
  if to_regclass('public.journal_entries') is not null then
    drop trigger if exists trg_journal_entries_immutable on public.journal_entries;
    create trigger trg_journal_entries_immutable before update or delete on public.journal_entries
      for each row execute function public.prevent_posted_child_mutation();
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- M-03b: Audit-log forgery — server always stamps identity, time and IP
-- ----------------------------------------------------------------------------
create or replace function public.stamp_audit_log_ip()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    new.user_id := auth.uid();
    new.user_email := coalesce(auth.jwt() ->> 'email', new.user_email);
    new.created_at := now();
    new.ip_address := public.get_client_ip_address();
  elsif new.ip_address is null or trim(new.ip_address) = '' then
    new.ip_address := public.get_client_ip_address();
  end if;
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- M-03c: Private GCash receipts bucket + replay protection
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is not null then
    update storage.buckets set public = false where id = 'receipts';
  end if;
end $$;

do $$
begin
  if to_regclass('storage.objects') is not null then
    drop policy if exists "Receipts are public" on storage.objects;
    drop policy if exists "receipts_select_owner_or_admin" on storage.objects;
    create policy "receipts_select_owner_or_admin" on storage.objects for select to authenticated
      using (
        bucket_id = 'receipts'
        and (
          (storage.foldername(name))[1] = auth.uid()::text
          or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
        )
      );
  end if;
end $$;

do $$
begin
  if to_regclass('public.payment_requests') is not null then
    alter table public.payment_requests add column if not exists gcash_reference_no text;
    alter table public.payment_requests add column if not exists receipt_hash text;
    -- A receipt image path can only back one non-rejected request.
    create unique index if not exists uq_payment_requests_receipt_active
      on public.payment_requests (receipt_url)
      where receipt_url is not null and status <> 'rejected';
    create unique index if not exists uq_payment_requests_gcash_ref_active
      on public.payment_requests (gcash_reference_no)
      where gcash_reference_no is not null and status <> 'rejected';
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- M-03d: Invited Accountants/Bookkeepers can use 1604-C & BIR inventory tables
-- ----------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and qual ilike '%is_client_owner(client_id)%'
      and tablename in (
        select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
          and (c.relname like 'bir_inventory%' or c.relname like '%alphalist%' or c.relname like '%1604%')
      )
  loop
    execute format('drop policy if exists %I on %I.%I', r.policyname, r.schemaname, r.tablename);
    execute format(
      'create policy %I on %I.%I for all to authenticated using (public.can_access_client_operation(client_id::text, ''read'')) with check (public.can_access_client_operation(client_id::text, ''edit_transactions''))',
      r.policyname, r.schemaname, r.tablename);
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- M-03e: Staff username enumeration — unknown/disabled names now return an
--        indistinguishable synthetic address (login then fails with the generic
--        "Invalid login credentials"), so anon can no longer probe valid logins.
--        Function stays callable by anon because the login screen needs it.
-- ----------------------------------------------------------------------------
create or replace function public.resolve_managed_staff_login(p_login_name text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select lower(au.email)
      from public.account_managed_staff_credentials s
      join public.account_team_links l
        on l.owner_user_id = s.owner_user_id
       and l.member_user_id = s.auth_user_id
       and l.member_kind = 'managed'
       and l.member_role in ('staff', 'viewer')
       and l.status = 'active'
      join auth.users au on au.id = s.auth_user_id
      where s.is_active = true
        and lower(trim(s.login_name)) = lower(trim(coalesce(p_login_name, '')))
      limit 1
    ),
    'no-such-staff-' || md5(lower(trim(coalesce(p_login_name, '')))) || '@staff.invalid'
  );
$$;
revoke all on function public.resolve_managed_staff_login(text) from public;
grant execute on function public.resolve_managed_staff_login(text) to anon, authenticated;
