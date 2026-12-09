-- ============================================================================
-- CAPOTBOOKS Subscription Hardening + Accountant-First Pricing Migration (v2)
-- Run in Supabase -> SQL Editor AFTER scripts/modules_entitlements.sql.
-- 100% Idempotent: safe to re-run.
--
-- Security & Monetization Defenses Enforced in Database:
--   1. Profile billing/role column lock (blocks DevTools console self-promotion)
--   2. Business Owner strictly capped at 1 workspace (Free, Trial, and Paid)
--   3. Anti-delete-and-swap client slot tracking (30-day rolling slot cap)
--   4. Free Core 30 tx/month cap + workspaces #2+ read-only when expired
--   5. Expiring High-Volume Storage Pack (+10 GB, 30d/365d)
--   6. Server-side PHP catalog price & role validation in approve_payment_request()
--   7. Permanent TIN & normalized email trial-burning (survives account deletion)
-- ============================================================================

-- 1. Columns & tracking tables -----------------------------------------------
alter table public.profiles add column if not exists active_bundle text;
alter table public.profiles add column if not exists workspace_limit int default 1;
alter table public.profiles add column if not exists extra_storage_gb int default 0;
alter table public.profiles add column if not exists extra_storage_expires_at timestamptz;
alter table public.account_modules add column if not exists billing_cycle text not null default 'monthly';

-- Track normalized emails that already consumed a free trial (survives account deletion)
create table if not exists public.used_trial_emails (
  normalized_email text primary key,
  first_user_id uuid references public.profiles(id) on delete set null,
  first_used_at timestamptz not null default now()
);
alter table public.used_trial_emails enable row level security;

-- Track 9-digit TINs that already consumed a free trial (survives account deletion)
create table if not exists public.used_trial_tins (
  tin_digits text primary key,
  first_user_id uuid references public.profiles(id) on delete set null,
  first_used_at timestamptz not null default now()
);
alter table public.used_trial_tins enable row level security;

-- Track created client workspaces (prevents delete-and-swap cycling on 10/30-client plans)
create table if not exists public.workspace_slot_usage (
  owner_user_id uuid not null references public.profiles(id) on delete cascade,
  client_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (owner_user_id, client_id)
);
create index if not exists idx_workspace_slot_usage_owner_time
  on public.workspace_slot_usage(owner_user_id, created_at desc);
alter table public.workspace_slot_usage enable row level security;

-- 2. Email normalization helper (strips Gmail dots and +aliases) -------------
create or replace function public.normalize_trial_email(p_email text)
returns text
language plpgsql
immutable
as $$
declare
  v_clean text := lower(trim(coalesce(p_email, '')));
  v_local text;
  v_domain text;
begin
  if v_clean = '' or position('@' in v_clean) = 0 then
    return '';
  end if;
  v_local := split_part(v_clean, '@', 1);
  v_domain := split_part(v_clean, '@', 2);
  v_local := split_part(v_local, '+', 1);
  if v_domain in ('gmail.com', 'googlemail.com') then
    v_local := replace(v_local, '.', '');
    v_domain := 'gmail.com';
  end if;
  return v_local || '@' || v_domain;
end;
$$;

-- 3. FIX #1: Lock sensitive billing & role columns on public.profiles --------
create or replace function public.lock_profile_billing_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_is_admin boolean := false;
begin
  -- Allow SQL editor / service_role / trusted SECURITY DEFINER RPCs
  if v_uid is null or current_setting('capot.allow_billing_update', true) = '1' then
    return new;
  end if;

  select (role = 'admin') into v_is_admin from public.profiles where id = v_uid;
  if coalesce(v_is_admin, false) then
    return new;
  end if;

  -- Block non-admins from mutating billing/admin fields directly via browser SDK
  if new.role is distinct from old.role
     or new.trial_started_at is distinct from old.trial_started_at
     or new.trial_ends_at is distinct from old.trial_ends_at
     or new.active_bundle is distinct from old.active_bundle
     or new.workspace_limit is distinct from old.workspace_limit
     or new.extra_storage_gb is distinct from old.extra_storage_gb
     or new.extra_storage_expires_at is distinct from old.extra_storage_expires_at
     or new.subscription_plan is distinct from old.subscription_plan
     or new.subscription_status is distinct from old.subscription_status
     or new.subscription_expires_at is distinct from old.subscription_expires_at
     or new.subscription_activated_at is distinct from old.subscription_activated_at then
    raise exception 'Billing and privilege fields cannot be modified directly.'
      using errcode = '42501';
  end if;

  -- Allow choosing user_role ONCE during onboarding, then lock it against self-promotion
  if coalesce(old.user_role, '') <> '' and new.user_role is distinct from old.user_role then
    raise exception 'Account role cannot be changed after onboarding. Contact support to switch account type.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_lock_profile_billing_columns on public.profiles;
create trigger trg_lock_profile_billing_columns
  before update on public.profiles
  for each row execute function public.lock_profile_billing_columns();

-- 4. Helper: resolve effective workspace cap for an account owner ------------
create or replace function public.get_owner_workspace_limit(p_owner uuid)
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_is_admin boolean;
  v_role text;
  v_trial_end timestamptz;
  v_bundle text;
  v_has_paid boolean;
  v_custom_limit int;
begin
  select (role = 'admin'), lower(coalesce(user_role, '')), trial_ends_at,
         lower(coalesce(active_bundle, '')), workspace_limit
    into v_is_admin, v_role, v_trial_end, v_bundle, v_custom_limit
  from public.profiles where id = p_owner;

  if v_is_admin then
    return null; -- unlimited
  end if;

  -- Business Owner accounts are strictly capped at 1 workspace (Free, Trial, Paid).
  if v_role not in ('accountant', 'bookkeeper') then
    return 1;
  end if;

  select exists (
    select 1 from public.account_modules m
    where m.user_id = p_owner and m.expires_at > now()
  ) into v_has_paid;

  -- Accountant/Bookkeeper during active trial -> up to 10 clients
  if not v_has_paid and v_trial_end is not null and v_trial_end > now() then
    return 10;
  end if;

  -- Expired Free Core -> 1 workspace
  if not v_has_paid then
    return 1;
  end if;

  -- Paid Accountant / Bookkeeper tiers
  if v_bundle = 'firm_unlimited' then
    return null;
  elsif v_bundle = 'practice_pro' then
    return 30;
  elsif v_bundle = 'practice_starter' or v_bundle = 'practice' then
    return 10;
  end if;

  return coalesce(v_custom_limit, 1);
end;
$$;
revoke all on function public.get_owner_workspace_limit(uuid) from public;
grant execute on function public.get_owner_workspace_limit(uuid) to authenticated;

-- 5. FIX #5: Server-side expected catalog amount helper ----------------------
create or replace function public.expected_payment_amount(
  p_plan text,
  p_modules text[],
  p_cycle text
)
returns numeric
language plpgsql
immutable
as $$
declare
  v_plan text := lower(coalesce(p_plan, ''));
  v_mult numeric := case when lower(coalesce(p_cycle, 'monthly')) = 'annual' then 10 else 1 end;
  v_monthly numeric := 0;
  v_mod text;
begin
  if v_plan = 'essentials' then
    return 699 * v_mult;
  elsif v_plan = 'retail' then
    return 949 * v_mult;
  elsif v_plan = 'practice_starter' or v_plan = 'practice' then
    return 1999 * v_mult;
  elsif v_plan = 'practice_pro' then
    return 3499 * v_mult;
  elsif v_plan = 'firm_unlimited' then
    return 5499 * v_mult;
  elsif v_plan = 'storage_10gb' then
    return 299 * v_mult;
  end if;

  -- Custom a-la-carte selection
  if p_modules is not null then
    foreach v_mod in array p_modules loop
      v_monthly := v_monthly + case v_mod
        when 'accounting_books' then 349
        when 'reports'          then 249
        when 'billing'          then 249
        when 'compliance'       then 499
        when 'inventory'        then 349
        when 'team'             then 499
        else 0
      end;
    end loop;
  end if;

  -- Apply bundle discount if custom selection contains retail or essentials
  if p_modules is not null and array['accounting_books','reports','billing','inventory'] <@ p_modules then
    v_monthly := least(v_monthly, 949 + (v_monthly - (349 + 249 + 249 + 349)));
  elsif p_modules is not null and array['accounting_books','reports','billing'] <@ p_modules then
    v_monthly := least(v_monthly, 699 + (v_monthly - (349 + 249 + 249)));
  end if;

  return greatest(0, v_monthly) * v_mult;
end;
$$;

-- 6. Updated get_my_entitlements() (14-day trial + expiring storage + cycle) -
create or replace function public.get_my_entitlements()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_member boolean;
  v_role text;
  v_trial_start timestamptz;
  v_trial_end timestamptz;
  v_plan text;
  v_status text;
  v_plan_exp timestamptz;
  v_bundle text;
  v_mods jsonb;
  v_legacy text[];
  v_legacy_exp timestamptz;
  v_is_admin boolean;
  v_max_ws int;
  v_extra_gb int;
  v_extra_exp timestamptz;
  v_storage_gb int;
  v_norm_email text;
  v_email_used boolean;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  v_owner := public.entitlement_owner(v_uid);
  v_member := v_owner <> v_uid;

  select lower(coalesce(user_role, '')), trial_started_at, trial_ends_at,
         subscription_plan, subscription_status, subscription_expires_at,
         active_bundle, coalesce(extra_storage_gb, 0), extra_storage_expires_at
    into v_role, v_trial_start, v_trial_end, v_plan, v_status, v_plan_exp,
         v_bundle, v_extra_gb, v_extra_exp
  from public.profiles where id = v_owner;

  v_is_admin := exists (select 1 from public.profiles where id = v_uid and role = 'admin');

  -- Start the 14-day trial once, server-side, for account owners with a chosen role.
  if not v_member and v_trial_start is null and v_role <> '' then
    select public.normalize_trial_email(u.email) into v_norm_email
    from auth.users u where u.id = v_owner;

    v_email_used := false;
    if coalesce(v_norm_email, '') <> '' then
      select exists (
        select 1 from public.used_trial_emails e
        where e.normalized_email = v_norm_email
          and e.first_user_id is distinct from v_owner
      ) into v_email_used;
    end if;

    v_trial_start := now();
    if v_email_used then
      v_trial_end := now();
    else
      v_trial_end := now() + interval '14 days';
      if coalesce(v_norm_email, '') <> '' then
        insert into public.used_trial_emails (normalized_email, first_user_id)
        values (v_norm_email, v_owner)
        on conflict (normalized_email) do nothing;
      end if;
    end if;

    perform set_config('capot.allow_billing_update', '1', true);
    update public.profiles
       set trial_started_at = v_trial_start, trial_ends_at = v_trial_end
     where id = v_owner;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'module', m.module, 'expires_at', m.expires_at, 'source', m.source,
           'billing_cycle', coalesce(m.billing_cycle, 'monthly'))), '[]'::jsonb)
    into v_mods
  from public.account_modules m
  where m.user_id = v_owner and m.expires_at > now();

  if v_plan in ('starter','pro','enterprise')
     and coalesce(v_status, 'active') = 'active'
     and (v_plan_exp is null or v_plan_exp > now()) then
    v_legacy := case v_plan
      when 'starter' then array['accounting_books','reports','billing']
      when 'pro'     then array['accounting_books','reports','billing','compliance','inventory']
      else                array['accounting_books','reports','billing','compliance','inventory','team']
    end;
    v_legacy_exp := coalesce(v_plan_exp, now() + interval '3650 days');
    v_mods := v_mods || coalesce((
      select jsonb_agg(jsonb_build_object('module', x, 'expires_at', v_legacy_exp, 'source', 'legacy_plan', 'billing_cycle', 'annual'))
      from unnest(v_legacy) as x
    ), '[]'::jsonb);
  end if;

  v_max_ws := public.get_owner_workspace_limit(v_owner);

  -- FIX #3: Only include extra_storage_gb while extra_storage_expires_at is active
  v_storage_gb := case lower(coalesce(v_bundle, ''))
    when 'firm_unlimited'   then 50
    when 'practice_pro'     then 25
    when 'practice_starter' then 10
    else 2
  end + case when v_extra_exp is not null and v_extra_exp > now() then coalesce(v_extra_gb, 0) else 0 end;

  return jsonb_build_object(
    'trial_started_at', v_trial_start,
    'trial_ends_at',    v_trial_end,
    'modules',          v_mods,
    'is_team_member',   v_member,
    'is_admin',         v_is_admin,
    'max_workspaces',   v_max_ws,
    'storage_limit_gb', case when v_is_admin then null else v_storage_gb end,
    'active_bundle',    v_bundle,
    'server_now',       now()
  );
end;
$$;
revoke all on function public.get_my_entitlements() from public;
grant execute on function public.get_my_entitlements() to authenticated;

-- 7. Hardened approve_payment_request() (Price + Role + Expiring Storage) ----
create or replace function public.approve_payment_request(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req record;
  v_interval interval;
  v_mod text;
  v_allowed text[] := array['accounting_books','reports','billing','compliance','inventory','team'];
  v_ws_limit int;
  v_user_role text;
  v_final_mods text[];
  v_expected numeric;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') then
    raise exception 'Admin access required';
  end if;

  select * into v_req from public.payment_requests where id = p_request_id for update;
  if not found then
    raise exception 'Payment request not found';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'Request already %', v_req.status;
  end if;

  -- FIX #5: Server-side catalog amount sanity check
  v_expected := public.expected_payment_amount(v_req.plan, v_req.modules, v_req.billing_cycle);
  if v_expected > 0 and coalesce(v_req.amount, 0) < v_expected then
    raise exception 'Submitted amount (₱%) is below required catalog price (₱%) for % (%).',
      coalesce(v_req.amount, 0), v_expected, coalesce(v_req.plan, 'custom'), coalesce(v_req.billing_cycle, 'monthly');
  end if;

  perform set_config('capot.allow_billing_update', '1', true);
  v_interval := case v_req.billing_cycle when 'annual' then interval '365 days' else interval '30 days' end;

  if lower(coalesce(v_req.plan, '')) = 'storage_10gb' then
    -- FIX #3: Expiring High-Volume Storage Pack (+10 GB for 30d or 365d)
    update public.profiles
       set extra_storage_gb = case
             when extra_storage_expires_at is not null and extra_storage_expires_at > now()
               then coalesce(extra_storage_gb, 0) + 10
             else 10
           end,
           extra_storage_expires_at = greatest(coalesce(extra_storage_expires_at, now()), now()) + v_interval
     where id = v_req.user_id;
  elsif v_req.modules is not null and coalesce(array_length(v_req.modules, 1), 0) > 0 then
    select lower(coalesce(user_role, '')) into v_user_role from public.profiles where id = v_req.user_id;

    -- Accountant-First guard
    if v_user_role not in ('accountant', 'bookkeeper')
       and ('compliance' = any (v_req.modules) or lower(coalesce(v_req.plan, '')) in ('practice_starter', 'practice_pro', 'firm_unlimited', 'practice')) then
      raise exception 'Compliance and Practice bundles are reserved for Accountant / Bookkeeper accounts.';
    end if;

    -- Dependency guard: reports and compliance always require accounting_books
    v_final_mods := v_req.modules;
    if ('reports' = any (v_final_mods) or 'compliance' = any (v_final_mods))
       and not ('accounting_books' = any (v_final_mods)) then
      v_final_mods := array_append(v_final_mods, 'accounting_books');
    end if;

    foreach v_mod in array v_final_mods loop
      if not (v_mod = any (v_allowed)) then
        raise exception 'Unknown module: %', v_mod;
      end if;
      insert into public.account_modules (user_id, module, expires_at, source, billing_cycle, payment_request_id, updated_at)
      values (v_req.user_id, v_mod, now() + v_interval, 'purchase', coalesce(v_req.billing_cycle, 'monthly'), v_req.id, now())
      on conflict (user_id, module) do update
        set expires_at = greatest(account_modules.expires_at, now()) + v_interval,
            source = 'purchase',
            billing_cycle = case
              when account_modules.billing_cycle = 'annual' and account_modules.expires_at > now() then 'annual'
              else coalesce(v_req.billing_cycle, 'monthly')
            end,
            payment_request_id = excluded.payment_request_id,
            updated_at = now();
    end loop;

    v_ws_limit := case lower(coalesce(v_req.plan, ''))
      when 'firm_unlimited'   then null
      when 'practice_pro'     then 30
      when 'practice_starter' then 10
      when 'practice'         then 10
      else 1
    end;

    update public.profiles
       set active_bundle = coalesce(nullif(v_req.plan, ''), active_bundle),
           workspace_limit = v_ws_limit
     where id = v_req.user_id;
  else
    update public.profiles
       set subscription_plan = v_req.plan,
           subscription_status = 'active',
           subscription_activated_at = now(),
           subscription_expires_at = now() + interval '30 days'
     where id = v_req.user_id;
  end if;

  update public.payment_requests
     set status = 'approved',
         reviewed_by = auth.uid(),
         reviewed_at = now(),
         admin_notes = coalesce(admin_notes, 'Approved — modules activated.')
   where id = p_request_id;
end;
$$;
revoke all on function public.approve_payment_request(uuid) from public;
grant execute on function public.approve_payment_request(uuid) to authenticated;

-- 8. FIX #2: Workspace cap + anti-delete-and-swap 30-day rolling slot check --
create or replace function public.enforce_workspace_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_limit int;
  v_active_count int;
  v_rolling_slots int;
  v_effective_used int;
begin
  v_owner := coalesce(new.user_id, auth.uid());
  if v_owner is null then
    return new;
  end if;

  v_limit := public.get_owner_workspace_limit(v_owner);
  if v_limit is null then
    return new; -- unlimited (admin or Firm Unlimited)
  end if;

  select count(*) into v_active_count
  from public.clients
  where user_id = v_owner;

  select count(*) into v_rolling_slots
  from public.workspace_slot_usage
  where owner_user_id = v_owner
    and created_at >= now() - interval '30 days';

  v_effective_used := greatest(v_active_count, v_rolling_slots);

  if v_effective_used >= v_limit then
    raise exception 'Workspace slot limit reached (% of % used in the current 30-day window). Upgrade your plan to add more workspaces.',
      v_effective_used, v_limit
      using errcode = 'P0001';
  end if;

  insert into public.workspace_slot_usage (owner_user_id, client_id, created_at)
  values (v_owner, new.id, now())
  on conflict (owner_user_id, client_id) do nothing;

  return new;
end;
$$;

do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'clients') then
    drop trigger if exists trg_enforce_workspace_limit on public.clients;
    create trigger trg_enforce_workspace_limit
      before insert on public.clients
      for each row execute function public.enforce_workspace_limit();
  end if;
end $$;

-- 9. DB Trigger: Free Core 30 tx/mo cap + expired workspaces #2+ read-only ---
create or replace function public.enforce_free_tier_monthly_tx_cap()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_is_admin boolean;
  v_trial_end timestamptz;
  v_has_paid boolean;
  v_monthly_count int;
begin
  if v_uid is null then
    return new;
  end if;

  v_owner := public.entitlement_owner(v_uid);
  select (role = 'admin'), trial_ends_at
    into v_is_admin, v_trial_end
  from public.profiles where id = v_owner;

  if v_is_admin then
    return new;
  end if;

  if v_trial_end is not null and v_trial_end > now() then
    return new;
  end if;

  select exists (
    select 1 from public.account_modules m
    where m.user_id = v_owner and m.expires_at > now()
  ) into v_has_paid;

  if v_has_paid then
    return new;
  end if;

  if exists (
    select 1 from public.clients c
    where c.user_id = v_owner
      and c.id <> new.client_id
      and c.created_at < (select created_at from public.clients where id = new.client_id)
  ) then
    raise exception 'Only your primary workspace is writable on Free Core. Renew your plan to edit additional client workspaces.'
      using errcode = 'P0001';
  end if;

  select count(*) into v_monthly_count
  from public.transactions t
  join public.clients c on c.id = t.client_id
  where c.user_id = v_owner
    and t.created_at >= date_trunc('month', now());

  if v_monthly_count >= 30 then
    raise exception 'Free Core limit reached (30 transactions/month). Upgrade a module to continue recording.'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'transactions')
     and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'transactions' and column_name = 'created_at') then
    drop trigger if exists trg_enforce_free_tier_monthly_tx_cap on public.transactions;
    create trigger trg_enforce_free_tier_monthly_tx_cap
      before insert on public.transactions
      for each row execute function public.enforce_free_tier_monthly_tx_cap();
  end if;
end $$;

-- 10. DB Trigger: Permanent 9-digit TIN trial-farming prevention -------------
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
begin
  if v_owner is null then
    return new;
  end if;

  v_tin := left(regexp_replace(coalesce(new.tin, ''), '\D', '', 'g'), 9);
  if length(v_tin) < 9 or v_tin = '000000000' then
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
      where m.user_id = v_owner and m.expires_at > now()
    ) into v_has_paid;

    if not v_has_paid then
      perform set_config('capot.allow_billing_update', '1', true);
      update public.profiles
         set trial_ends_at = least(coalesce(trial_ends_at, now()), now())
       where id = v_owner;
    end if;
  end if;

  return new;
end;
$$;

do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'clients') then
    drop trigger if exists trg_prevent_trial_tin_farming on public.clients;
    create trigger trg_prevent_trial_tin_farming
      before insert or update of tin on public.clients
      for each row execute function public.prevent_trial_tin_farming();
  end if;
end $$;
