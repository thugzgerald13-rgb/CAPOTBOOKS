-- ============================================================================
-- CAPOTBOOKS Consolidated Security & Loophole Hardening Migration
-- (Covers Critical & High DB Findings: C-03, C-04, H-01, H-02, H-03, H-04, H-06)
--
-- Run ONCE in Supabase -> SQL Editor on existing CAPOTBOOKS deployments.
-- 100% Idempotent: safe to re-run at any time.
-- ============================================================================

-- ============================================================================
-- PART A: Subscription, Profile INSERT Lock, Workspace Seat Cap, & Payment Guards
--         (C-03, H-01, H-02, H-03, H-04)
-- ============================================================================

alter table public.profiles add column if not exists active_bundle text;
alter table public.profiles add column if not exists workspace_limit int default 1;
alter table public.profiles add column if not exists extra_storage_gb int default 0;
alter table public.profiles add column if not exists extra_storage_expires_at timestamptz;
alter table public.account_modules add column if not exists billing_cycle text not null default 'monthly';
alter table public.account_modules add column if not exists annual_expires_at timestamptz;

update public.account_modules
   set annual_expires_at = expires_at
 where billing_cycle = 'annual'
   and annual_expires_at is null
   and expires_at > now();

create table if not exists public.used_trial_emails (
  normalized_email text primary key,
  first_user_id uuid references public.profiles(id) on delete set null,
  first_used_at timestamptz not null default now()
);
alter table public.used_trial_emails enable row level security;

create table if not exists public.used_trial_tins (
  tin_digits text primary key,
  first_user_id uuid references public.profiles(id) on delete set null,
  first_used_at timestamptz not null default now()
);
alter table public.used_trial_tins enable row level security;

-- H-01: workspace_slot_usage.client_id MUST be TEXT to match public.clients.id
create table if not exists public.workspace_slot_usage (
  owner_user_id uuid not null references public.profiles(id) on delete cascade,
  client_id text not null,
  created_at timestamptz not null default now(),
  primary key (owner_user_id, client_id)
);

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'workspace_slot_usage'
      and column_name = 'client_id'
      and data_type <> 'text'
  ) then
    alter table public.workspace_slot_usage
      alter column client_id type text using client_id::text;
  end if;
end $$;

create index if not exists idx_workspace_slot_usage_owner_time
  on public.workspace_slot_usage(owner_user_id, created_at desc);
alter table public.workspace_slot_usage enable row level security;

-- C-03: Lock billing & privilege columns on BEFORE INSERT OR UPDATE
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
  if v_uid is null or current_setting('capot.allow_billing_update', true) = '1' then
    return new;
  end if;

  select (role = 'admin') into v_is_admin from public.profiles where id = v_uid;
  if coalesce(v_is_admin, false) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.id is distinct from v_uid then
      raise exception 'Cannot create a profile for another user.'
        using errcode = '42501';
    end if;

    if new.role is not null
       or new.trial_started_at is not null
       or new.trial_ends_at is not null
       or new.active_bundle is not null
       or coalesce(new.workspace_limit, 1) <> 1
       or coalesce(new.extra_storage_gb, 0) <> 0
       or new.extra_storage_expires_at is not null
       or coalesce(new.subscription_plan, 'free') <> 'free'
       or coalesce(new.subscription_status, 'active') <> 'active'
       or new.subscription_expires_at is not null
       or new.subscription_activated_at is not null then
      raise exception 'Billing and privilege fields cannot be set directly on profile creation.'
        using errcode = '42501';
    end if;

    if coalesce(new.user_role, '') <> ''
       and lower(trim(new.user_role)) not in ('owner', 'accountant', 'bookkeeper') then
      raise exception 'Invalid initial account role.'
        using errcode = '42501';
    end if;

    new.workspace_limit := 1;
    new.extra_storage_gb := 0;
    new.subscription_plan := 'free';
    new.subscription_status := 'active';
    return new;
  end if;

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

  if coalesce(old.user_role, '') = '' and coalesce(new.user_role, '') <> '' then
    if lower(trim(new.user_role)) not in ('owner', 'accountant', 'bookkeeper') then
      raise exception 'Invalid account role.'
        using errcode = '42501';
    end if;
  elsif coalesce(old.user_role, '') <> '' and new.user_role is distinct from old.user_role then
    raise exception 'Account role cannot be changed after onboarding. Contact support to switch account type.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_lock_profile_billing_columns on public.profiles;
create trigger trg_lock_profile_billing_columns
  before insert or update on public.profiles
  for each row execute function public.lock_profile_billing_columns();

create or replace function public.owner_has_active_paid_or_trial(p_owner uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_is_admin boolean;
  v_trial_end timestamptz;
  v_plan text;
  v_status text;
  v_plan_exp timestamptz;
  v_has_mod boolean;
begin
  if p_owner is null then
    return false;
  end if;

  select (role = 'admin'), trial_ends_at, subscription_plan, subscription_status, subscription_expires_at
    into v_is_admin, v_trial_end, v_plan, v_status, v_plan_exp
  from public.profiles
  where id = p_owner;

  if coalesce(v_is_admin, false) then
    return true;
  end if;

  if v_trial_end is not null and v_trial_end > now() then
    return true;
  end if;

  select exists (
    select 1 from public.account_modules m
    where m.user_id = p_owner and m.expires_at > now()
  ) into v_has_mod;

  if v_has_mod then
    return true;
  end if;

  if v_plan in ('starter', 'pro', 'enterprise')
     and coalesce(v_status, 'active') = 'active'
     and (v_plan_exp is null or v_plan_exp > now()) then
    return true;
  end if;

  return false;
end;
$$;
revoke all on function public.owner_has_active_paid_or_trial(uuid) from public;
grant execute on function public.owner_has_active_paid_or_trial(uuid) to authenticated;

-- H-04: Practice workspace limits require all 6 Practice modules active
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
  v_plan text;
  v_status text;
  v_plan_exp timestamptz;
  v_has_paid boolean;
  v_has_all_practice_mods boolean;
begin
  select (role = 'admin'), lower(coalesce(user_role, '')), trial_ends_at,
         lower(coalesce(active_bundle, '')), subscription_plan, subscription_status, subscription_expires_at
    into v_is_admin, v_role, v_trial_end, v_bundle, v_plan, v_status, v_plan_exp
  from public.profiles where id = p_owner;

  if coalesce(v_is_admin, false) then
    return null;
  end if;

  if v_role not in ('accountant', 'bookkeeper') then
    return 1;
  end if;

  select exists (
    select 1 from public.account_modules m
    where m.user_id = p_owner and m.expires_at > now()
  ) into v_has_paid;

  if not v_has_paid
     and v_plan in ('starter', 'pro', 'enterprise')
     and coalesce(v_status, 'active') = 'active'
     and (v_plan_exp is null or v_plan_exp > now()) then
    v_has_paid := true;
  end if;

  if not v_has_paid and v_trial_end is not null and v_trial_end > now() then
    return 10;
  end if;

  if not v_has_paid then
    return 1;
  end if;

  select (count(distinct m.module) >= 6) into v_has_all_practice_mods
  from public.account_modules m
  where m.user_id = p_owner
    and m.expires_at > now()
    and m.module in ('accounting_books','reports','billing','inventory','team','compliance');

  if v_has_all_practice_mods then
    if v_bundle = 'firm_unlimited' then
      return null;
    elsif v_bundle = 'practice_pro' then
      return 30;
    elsif v_bundle in ('practice_starter', 'practice') then
      return 10;
    end if;
  end if;

  if v_plan = 'enterprise'
     and coalesce(v_status, 'active') = 'active'
     and (v_plan_exp is null or v_plan_exp > now()) then
    return 30;
  end if;

  return 1;
end;
$$;
revoke all on function public.get_owner_workspace_limit(uuid) from public;
grant execute on function public.get_owner_workspace_limit(uuid) to authenticated;

-- H-03: Hardened catalog amount helper & payment request approval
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
  v_plan text := lower(trim(coalesce(p_plan, '')));
  v_mult numeric := case when lower(trim(coalesce(p_cycle, 'monthly'))) = 'annual' then 10 else 1 end;
  v_bundle_mods text[];
  v_base_monthly numeric := 0;
  v_extra_monthly numeric := 0;
  v_monthly numeric := 0;
  v_seen text[] := array[]::text[];
  v_mod text;
begin
  if v_plan = 'storage_10gb' then
    return 299 * v_mult;
  end if;

  if v_plan in ('essentials', 'retail', 'practice_starter', 'practice', 'practice_pro', 'firm_unlimited') then
    if v_plan = 'essentials' then
      v_base_monthly := 699;
      v_bundle_mods := array['accounting_books','reports','billing'];
    elsif v_plan = 'retail' then
      v_base_monthly := 949;
      v_bundle_mods := array['accounting_books','reports','billing','inventory'];
    elsif v_plan in ('practice_starter', 'practice') then
      v_base_monthly := 1999;
      v_bundle_mods := array['accounting_books','reports','billing','inventory','team','compliance'];
    elsif v_plan = 'practice_pro' then
      v_base_monthly := 3499;
      v_bundle_mods := array['accounting_books','reports','billing','inventory','team','compliance'];
    elsif v_plan = 'firm_unlimited' then
      v_base_monthly := 5499;
      v_bundle_mods := array['accounting_books','reports','billing','inventory','team','compliance'];
    end if;

    if p_modules is not null then
      foreach v_mod in array p_modules loop
        if not (v_mod = any (v_seen)) then
          v_seen := array_append(v_seen, v_mod);
          if not (v_mod = any (v_bundle_mods)) then
            v_extra_monthly := v_extra_monthly + case v_mod
              when 'accounting_books' then 349
              when 'reports'          then 249
              when 'billing'          then 249
              when 'compliance'       then 499
              when 'inventory'        then 349
              when 'team'             then 499
              else 999999
            end;
          end if;
        end if;
      end loop;
    end if;

    return (v_base_monthly + v_extra_monthly) * v_mult;
  end if;

  if p_modules is null or coalesce(array_length(p_modules, 1), 0) = 0 then
    return -1;
  end if;

  foreach v_mod in array p_modules loop
    if not (v_mod = any (v_seen)) then
      v_seen := array_append(v_seen, v_mod);
      if ('reports' = v_mod or 'compliance' = v_mod)
         and not ('accounting_books' = any (p_modules))
         and not ('accounting_books' = any (v_seen)) then
        v_seen := array_append(v_seen, 'accounting_books');
        v_monthly := v_monthly + 349;
      end if;
      v_monthly := v_monthly + case v_mod
        when 'accounting_books' then 349
        when 'reports'          then 249
        when 'billing'          then 249
        when 'compliance'       then 499
        when 'inventory'        then 349
        when 'team'             then 499
        else 999999
      end;
    end if;
  end loop;

  if array['accounting_books','reports','billing','inventory'] <@ v_seen then
    v_monthly := least(v_monthly, 949 + (v_monthly - (349 + 249 + 249 + 349)));
  elsif array['accounting_books','reports','billing'] <@ v_seen then
    v_monthly := least(v_monthly, 699 + (v_monthly - (349 + 249 + 249)));
  end if;

  if v_monthly <= 0 then
    return -1;
  end if;

  return v_monthly * v_mult;
end;
$$;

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
           'module', m.module,
           'expires_at', m.expires_at,
           'source', m.source,
           'billing_cycle', case
             when m.source = 'admin' then coalesce(m.billing_cycle, 'annual')
             when m.annual_expires_at is not null and m.annual_expires_at > now() then 'annual'
             else 'monthly'
           end
         )), '[]'::jsonb)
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

create or replace function public.approve_payment_request(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req record;
  v_plan text;
  v_cycle text;
  v_interval interval;
  v_mod text;
  v_allowed text[] := array['accounting_books','reports','billing','compliance','inventory','team'];
  v_bundle_mods text[];
  v_final_mods text[] := array[]::text[];
  v_ws_limit int;
  v_user_role text;
  v_expected numeric;
  v_old_gb int;
  v_old_exp timestamptz;
  v_rem_sec numeric;
  v_add_sec numeric;
  v_new_gb int;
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

  v_plan := lower(trim(coalesce(v_req.plan, '')));
  v_cycle := case when lower(trim(coalesce(v_req.billing_cycle, 'monthly'))) = 'annual' then 'annual' else 'monthly' end;

  v_expected := public.expected_payment_amount_for_owner(v_plan, v_req.modules, v_cycle, v_req.user_id);
  if v_expected <= 0 then
    raise exception 'Unsupported or unpriced plan/module combination (%). Reject this request and ask the user to resubmit from Plan & Billing.',
      coalesce(v_req.plan, 'empty');
  end if;
  if coalesce(v_req.amount, 0) < v_expected then
    raise exception 'Submitted amount (₱%) is below required catalog price (₱%) for % (%).',
      coalesce(v_req.amount, 0), v_expected, coalesce(v_req.plan, 'custom'), v_cycle;
  end if;

  perform set_config('capot.allow_billing_update', '1', true);
  v_interval := case v_cycle when 'annual' then interval '365 days' else interval '30 days' end;

  if v_plan = 'storage_10gb' then
    if not public.owner_has_active_paid_or_trial(v_req.user_id) then
      raise exception 'User has no active paid module or trial; activate a base module before approving a Storage Add-on Pack.';
    end if;

    select coalesce(extra_storage_gb, 0), extra_storage_expires_at
      into v_old_gb, v_old_exp
    from public.profiles
    where id = v_req.user_id;

    v_add_sec := extract(epoch from v_interval);
    if v_old_exp is null or v_old_exp <= now() or v_old_gb <= 0 then
      update public.profiles
         set extra_storage_gb = 10,
             extra_storage_expires_at = now() + v_interval
       where id = v_req.user_id;
    elsif v_old_gb = 10 and v_old_exp <= now() + interval '7 days' then
      update public.profiles
         set extra_storage_gb = 10,
             extra_storage_expires_at = v_old_exp + v_interval
       where id = v_req.user_id;
    else
      v_rem_sec := greatest(0, extract(epoch from (v_old_exp - now())));
      v_new_gb := v_old_gb + 10;
      update public.profiles
         set extra_storage_gb = v_new_gb,
             extra_storage_expires_at = now() + make_interval(secs => ((v_rem_sec * v_old_gb + v_add_sec * 10) / v_new_gb)::double precision)
       where id = v_req.user_id;
    end if;
  else
    select lower(coalesce(user_role, '')) into v_user_role from public.profiles where id = v_req.user_id;

    v_bundle_mods := case v_plan
      when 'essentials'       then array['accounting_books','reports','billing']
      when 'retail'           then array['accounting_books','reports','billing','inventory']
      when 'practice_starter' then array['accounting_books','reports','billing','inventory','team','compliance']
      when 'practice'         then array['accounting_books','reports','billing','inventory','team','compliance']
      when 'practice_pro'     then array['accounting_books','reports','billing','inventory','team','compliance']
      when 'firm_unlimited'   then array['accounting_books','reports','billing','inventory','team','compliance']
      else array[]::text[]
    end;

    foreach v_mod in array v_bundle_mods loop
      if not (v_mod = any (v_final_mods)) then
        v_final_mods := array_append(v_final_mods, v_mod);
      end if;
    end loop;
    if v_req.modules is not null then
      foreach v_mod in array v_req.modules loop
        if not (v_mod = any (v_allowed)) then
          raise exception 'Unknown module: %', v_mod;
        end if;
        if not (v_mod = any (v_final_mods)) then
          v_final_mods := array_append(v_final_mods, v_mod);
        end if;
      end loop;
    end if;

    if coalesce(array_length(v_final_mods, 1), 0) = 0 then
      raise exception 'No valid modules specified in payment request.';
    end if;

    if v_user_role not in ('accountant', 'bookkeeper')
       and ('compliance' = any (v_final_mods) or v_plan in ('practice_starter', 'practice_pro', 'firm_unlimited', 'practice')) then
      raise exception 'Compliance and Practice bundles are reserved for Accountant / Bookkeeper accounts.';
    end if;

    if ('reports' = any (v_final_mods) or 'compliance' = any (v_final_mods))
       and not ('accounting_books' = any (v_final_mods)) then
      v_final_mods := array_append(v_final_mods, 'accounting_books');
    end if;

    foreach v_mod in array v_final_mods loop
      insert into public.account_modules (
        user_id, module, expires_at, annual_expires_at, source, billing_cycle, payment_request_id, updated_at
      )
      values (
        v_req.user_id,
        v_mod,
        now() + v_interval,
        case when v_cycle = 'annual' then now() + interval '365 days' else null end,
        'purchase',
        v_cycle,
        v_req.id,
        now()
      )
      on conflict (user_id, module) do update
        set expires_at = greatest(account_modules.expires_at, now()) + v_interval,
            annual_expires_at = case
              when v_cycle = 'annual'
                then greatest(coalesce(account_modules.annual_expires_at, now()), now()) + interval '365 days'
              else account_modules.annual_expires_at
            end,
            source = 'purchase',
            billing_cycle = case
              when v_cycle = 'annual' then 'annual'
              when account_modules.annual_expires_at is not null and account_modules.annual_expires_at > now() then 'annual'
              else 'monthly'
            end,
            payment_request_id = excluded.payment_request_id,
            updated_at = now();
    end loop;

    v_ws_limit := case v_plan
      when 'firm_unlimited'   then null
      when 'practice_pro'     then 30
      when 'practice_starter' then 10
      when 'practice'         then 10
      else 1
    end;

    update public.profiles
       set active_bundle = case
             when v_plan in ('essentials','retail','practice_starter','practice','practice_pro','firm_unlimited') then v_plan
             else active_bundle
           end,
           workspace_limit = case
             when v_plan in ('essentials','retail','practice_starter','practice','practice_pro','firm_unlimited') then v_ws_limit
             else coalesce(workspace_limit, 1)
           end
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

-- H-01: Workspace creation slot cap with TEXT client_id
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
    return new;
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
  values (v_owner, new.id::text, now())
  on conflict (owner_user_id, client_id) do nothing;

  return new;
end;
$$;

do $$
begin
  if to_regclass('public.clients') is not null then
    drop trigger if exists trg_enforce_workspace_limit on public.clients;
    create trigger trg_enforce_workspace_limit
      before insert on public.clients
      for each row execute function public.enforce_workspace_limit();
  end if;
end $$;

-- H-02 & H-04: Workspace seat-rank writability + Free Core 30 tx/month cap
create or replace function public.enforce_workspace_and_free_tier_limits()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_caller_owner uuid;
  v_client_id text := new.client_id::text;
  v_client_owner uuid;
  v_client_created_at timestamptz;
  v_ws_limit int;
  v_earlier_ws int;
  v_monthly_count int;
begin
  if v_uid is null or coalesce(current_setting('app.account_deletion', true), '') = 'true' then
    return new;
  end if;

  if exists (select 1 from public.profiles where id = v_uid and role = 'admin') then
    return new;
  end if;

  select c.user_id, c.created_at
    into v_client_owner, v_client_created_at
  from public.clients c
  where c.id = v_client_id;

  if v_client_owner is null then
    return new;
  end if;

  v_ws_limit := public.get_owner_workspace_limit(v_client_owner);
  if v_ws_limit is not null then
    select count(*) into v_earlier_ws
    from public.clients c
    where c.user_id = v_client_owner
      and c.id <> v_client_id
      and (
        c.created_at < v_client_created_at
        or (c.created_at = v_client_created_at and c.id < v_client_id)
      );

    if v_earlier_ws >= v_ws_limit then
      raise exception 'This client workspace is read-only under your current plan (% active workspace(s) included). Upgrade to a Practice plan in Plan & Billing to edit additional client workspaces.',
        v_ws_limit
        using errcode = 'P0001';
    end if;
  end if;

  v_caller_owner := public.entitlement_owner(v_uid);
  if public.owner_has_active_paid_or_trial(v_client_owner)
     or (v_caller_owner is distinct from v_client_owner and public.owner_has_active_paid_or_trial(v_caller_owner)) then
    return new;
  end if;

  if tg_table_name = 'app_files' then
    raise exception 'Cloud file & receipt storage requires an active trial or paid plan. Upgrade in Plan & Billing.'
      using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' then
    if tg_table_name in (
      'billing_invoices', 'journal_vouchers', 'debit_credit_memos',
      'check_vouchers', 'miscellaneous_payments', 'inventory_items', 'inventory_movements'
    ) then
      raise exception 'This module requires an active subscription. Upgrade in Plan & Billing.'
        using errcode = 'P0001';
    end if;

    if tg_table_name in ('sales', 'purchases') then
      select (
        coalesce((
          select count(*) from public.sales s
          join public.clients c on c.id = s.client_id
          where c.user_id = v_client_owner
            and s.created_at >= date_trunc('month', now())
        ), 0)
        +
        coalesce((
          select count(*) from public.purchases p
          join public.clients c on c.id = p.client_id
          where c.user_id = v_client_owner
            and p.created_at >= date_trunc('month', now())
        ), 0)
      ) into v_monthly_count;

      if v_monthly_count >= 30 then
        raise exception 'Free Core limit reached (30 transactions/month across Income & Purchases). Upgrade in Plan & Billing for unlimited recording.'
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  return new;
end;
$$;

do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array[
    'sales', 'purchases', 'billing_invoices', 'journal_vouchers',
    'debit_credit_memos', 'check_vouchers', 'miscellaneous_payments',
    'inventory_items', 'inventory_movements', 'app_files'
  ] loop
    if to_regclass('public.' || v_tbl) is not null then
      execute format('drop trigger if exists trg_enforce_free_tier_monthly_tx_cap on public.%I', v_tbl);
      execute format('drop trigger if exists trg_enforce_workspace_and_free_tier on public.%I', v_tbl);
      execute format(
        'create trigger trg_enforce_workspace_and_free_tier before insert or update on public.%I for each row execute function public.enforce_workspace_and_free_tier_limits()',
        v_tbl
      );
    end if;
  end loop;
end $$;

-- ============================================================================
-- PART B: Team Module Entitlement Enforcement (H-06)
-- ============================================================================

create or replace function public.owner_has_active_team_entitlement(p_owner uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_is_admin boolean := false;
  v_trial_end timestamptz;
  v_plan text;
  v_status text;
  v_plan_exp timestamptz;
  v_has_team_mod boolean := false;
begin
  if p_owner is null then
    return false;
  end if;

  if to_regclass('public.profiles') is not null then
    select (role = 'admin'), trial_ends_at, subscription_plan, subscription_status, subscription_expires_at
      into v_is_admin, v_trial_end, v_plan, v_status, v_plan_exp
    from public.profiles
    where id = p_owner;
  end if;

  if coalesce(v_is_admin, false) then
    return true;
  end if;

  if v_trial_end is not null and v_trial_end > now() then
    return true;
  end if;

  if to_regclass('public.account_modules') is not null then
    select exists (
      select 1 from public.account_modules m
      where m.user_id = p_owner and m.module = 'team' and m.expires_at > now()
    ) into v_has_team_mod;
    if v_has_team_mod then
      return true;
    end if;
  end if;

  if v_plan = 'enterprise'
     and coalesce(v_status, 'active') = 'active'
     and (v_plan_exp is null or v_plan_exp > now()) then
    return true;
  end if;

  return false;
end;
$$;
revoke all on function public.owner_has_active_team_entitlement(uuid) from public;
grant execute on function public.owner_has_active_team_entitlement(uuid) to authenticated;

do $$
begin
  if to_regprocedure('public.can_access_client_operation(text,text)') is not null then
    execute $fn$
      create or replace function public.can_access_client_operation(
        p_client_id text,
        p_permission text
      )
      returns boolean
      language plpgsql
      stable
      security definer
      set search_path = public
      as $body$
      declare
        v_client_owner uuid;
        v_link record;
        v_legacy record;
        v_grant jsonb;
        v_permission text := lower(trim(coalesce(p_permission, '')));
      begin
        if auth.uid() is null or p_client_id is null then
          return false;
        end if;

        select c.user_id into v_client_owner
        from public.clients c
        where c.id = p_client_id;

        if v_client_owner is null then
          return false;
        end if;

        if v_client_owner = auth.uid() then
          return true;
        end if;

        if to_regclass('public.account_team_links') is not null then
          select l.owner_user_id, l.member_role, l.status, l.member_kind
            into v_link
          from public.account_team_links l
          where l.owner_user_id = v_client_owner
            and l.member_user_id = auth.uid()
          order by l.created_at desc
          limit 1;

          if found then
            if v_link.status <> 'active' then
              return false;
            end if;

            if (coalesce(v_link.member_kind, '') = 'managed' or lower(coalesce(v_link.member_role, '')) in ('staff', 'viewer'))
               and not public.owner_has_active_team_entitlement(v_client_owner) then
              return false;
            end if;

            select p.permissions into v_grant
            from public.account_team_client_permissions p
            where p.owner_user_id = v_client_owner
              and p.member_user_id = auth.uid()
              and p.client_id = p_client_id
            limit 1;

            if v_permission = 'read' then
              return (
                public.team_role_allows_permission(v_link.member_role, 'edit_transactions')
                  and coalesce((v_grant ->> 'edit_transactions') = 'true', false)
              ) or (
                public.team_role_allows_permission(v_link.member_role, 'delete_transactions')
                  and coalesce((v_grant ->> 'delete_transactions') = 'true', false)
              ) or (
                public.team_role_allows_permission(v_link.member_role, 'approve_journal')
                  and coalesce((v_grant ->> 'approve_journal') = 'true', false)
              ) or (
                public.team_role_allows_permission(v_link.member_role, 'view_reports')
                  and coalesce((v_grant ->> 'view_reports') = 'true', false)
              ) or (
                public.team_role_allows_permission(v_link.member_role, 'export_data')
                  and coalesce((v_grant ->> 'export_data') = 'true', false)
              ) or (
                public.team_role_allows_permission(v_link.member_role, 'lock_period')
                  and coalesce((v_grant ->> 'lock_period') = 'true', false)
              ) or (
                public.team_role_allows_permission(v_link.member_role, 'manage_users')
                  and coalesce((v_grant ->> 'manage_users') = 'true', false)
              ) or (
                public.team_role_allows_permission(v_link.member_role, 'manage_settings')
                  and coalesce((v_grant ->> 'manage_settings') = 'true', false)
              );
            end if;

            if not public.team_role_allows_permission(v_link.member_role, v_permission) then
              return false;
            end if;

            return coalesce((v_grant ->> v_permission) = 'true', false);
          end if;
        end if;

        begin
          select am.role, am.is_active into v_legacy
          from public.account_membership am
          join public.business_accounts ba on ba.id = am.account_id
          where ba.owner_id = v_client_owner
            and am.user_id = auth.uid()
          order by am.created_at desc
          limit 1;

          if found then
            if not v_legacy.is_active or not public.owner_has_active_team_entitlement(v_client_owner) then
              return false;
            end if;
            if v_permission = 'read' then
              return public.team_role_allows_permission(v_legacy.role, 'edit_transactions')
                or public.team_role_allows_permission(v_legacy.role, 'delete_transactions')
                or public.team_role_allows_permission(v_legacy.role, 'approve_journal')
                or public.team_role_allows_permission(v_legacy.role, 'view_reports')
                or public.team_role_allows_permission(v_legacy.role, 'export_data')
                or public.team_role_allows_permission(v_legacy.role, 'lock_period');
            end if;
            return public.team_role_allows_permission(v_legacy.role, v_permission);
          end if;
        exception when undefined_table then
          null;
        end;

        return false;
      end;
      $body$;
    $fn$;
  end if;
end $$;

-- ============================================================================
-- PART C: Per-Client & Per-Capability Multi-Tenant RBAC Hardening (C-04)
-- ============================================================================

create or replace function public.can_perform_client_action(
  p_client_id text,
  p_permission text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or p_client_id is null or trim(p_client_id) = '' then
    return false;
  end if;

  if to_regprocedure('public.can_access_client_operation(text,text)') is not null then
    return public.can_access_client_operation(p_client_id, p_permission);
  end if;

  return exists (
    select 1 from public.clients c
    where c.id = p_client_id and c.user_id = auth.uid()
  );
end;
$$;
revoke all on function public.can_perform_client_action(text, text) from public;
grant execute on function public.can_perform_client_action(text, text) to authenticated;

create or replace function public.can_access_client_workspace(p_client_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  return public.can_perform_client_action(p_client_id, 'read');
end;
$$;
revoke all on function public.can_access_client_workspace(text) from public;
grant execute on function public.can_access_client_workspace(text) to authenticated;

-- Capability-scoped RLS on accounting_period_locks (`lock_period` required for writes)
do $$
begin
  if to_regclass('public.accounting_period_locks') is not null then
    drop policy if exists "period_locks_select_authenticated" on public.accounting_period_locks;
    drop policy if exists "period_locks_upsert_authenticated" on public.accounting_period_locks;
    drop policy if exists "period_locks_select_tenant" on public.accounting_period_locks;
    drop policy if exists "period_locks_write_tenant" on public.accounting_period_locks;
    drop policy if exists "period_locks_insert_tenant" on public.accounting_period_locks;
    drop policy if exists "period_locks_update_tenant" on public.accounting_period_locks;
    drop policy if exists "period_locks_delete_tenant" on public.accounting_period_locks;

    create policy "period_locks_select_tenant"
      on public.accounting_period_locks for select to authenticated
      using (public.can_perform_client_action(client_id, 'read'));
    create policy "period_locks_insert_tenant"
      on public.accounting_period_locks for insert to authenticated
      with check (public.can_perform_client_action(client_id, 'lock_period'));
    create policy "period_locks_update_tenant"
      on public.accounting_period_locks for update to authenticated
      using (public.can_perform_client_action(client_id, 'lock_period'))
      with check (public.can_perform_client_action(client_id, 'lock_period'));
    create policy "period_locks_delete_tenant"
      on public.accounting_period_locks for delete to authenticated
      using (public.can_perform_client_action(client_id, 'lock_period'));
  end if;
end $$;

-- Capability-scoped RLS on debit_credit_memos
do $$
begin
  if to_regclass('public.debit_credit_memos') is not null then
    drop policy if exists debit_credit_memos_workspace_access on public.debit_credit_memos;
    drop policy if exists debit_credit_memos_select_authorized on public.debit_credit_memos;
    drop policy if exists debit_credit_memos_insert_authorized on public.debit_credit_memos;
    drop policy if exists debit_credit_memos_update_authorized on public.debit_credit_memos;
    drop policy if exists debit_credit_memos_delete_authorized on public.debit_credit_memos;

    create policy debit_credit_memos_select_authorized
      on public.debit_credit_memos for select to authenticated
      using (public.can_perform_client_action(client_id, 'read'));
    create policy debit_credit_memos_insert_authorized
      on public.debit_credit_memos for insert to authenticated
      with check (public.can_perform_client_action(client_id, 'edit_transactions'));
    create policy debit_credit_memos_update_authorized
      on public.debit_credit_memos for update to authenticated
      using (public.can_perform_client_action(client_id, 'edit_transactions'))
      with check (public.can_perform_client_action(client_id, 'edit_transactions'));
    create policy debit_credit_memos_delete_authorized
      on public.debit_credit_memos for delete to authenticated
      using (public.can_perform_client_action(client_id, 'delete_transactions'));
  end if;
end $$;

-- Capability-scoped RLS on gl_journal_batches & gl_posting_lines
do $$
begin
  if to_regclass('public.gl_journal_batches') is not null then
    drop policy if exists gl_batches_access on public.gl_journal_batches;
    drop policy if exists gl_batches_select_authorized on public.gl_journal_batches;
    drop policy if exists gl_batches_insert_authorized on public.gl_journal_batches;
    drop policy if exists gl_batches_update_authorized on public.gl_journal_batches;
    drop policy if exists gl_batches_delete_authorized on public.gl_journal_batches;

    create policy gl_batches_select_authorized
      on public.gl_journal_batches for select to authenticated
      using (public.can_perform_client_action(client_id, 'read'));
    create policy gl_batches_insert_authorized
      on public.gl_journal_batches for insert to authenticated
      with check (public.can_perform_client_action(client_id, 'edit_transactions'));
    create policy gl_batches_update_authorized
      on public.gl_journal_batches for update to authenticated
      using (public.can_perform_client_action(client_id, 'edit_transactions'))
      with check (public.can_perform_client_action(client_id, 'edit_transactions'));
    create policy gl_batches_delete_authorized
      on public.gl_journal_batches for delete to authenticated
      using (public.can_perform_client_action(client_id, 'delete_transactions'));
  end if;

  if to_regclass('public.gl_posting_lines') is not null then
    drop policy if exists gl_lines_access on public.gl_posting_lines;
    drop policy if exists gl_lines_select_authorized on public.gl_posting_lines;
    drop policy if exists gl_lines_insert_authorized on public.gl_posting_lines;
    drop policy if exists gl_lines_update_authorized on public.gl_posting_lines;
    drop policy if exists gl_lines_delete_authorized on public.gl_posting_lines;

    create policy gl_lines_select_authorized
      on public.gl_posting_lines for select to authenticated
      using (public.can_perform_client_action(client_id, 'read'));
    create policy gl_lines_insert_authorized
      on public.gl_posting_lines for insert to authenticated
      with check (public.can_perform_client_action(client_id, 'edit_transactions'));
    create policy gl_lines_update_authorized
      on public.gl_posting_lines for update to authenticated
      using (public.can_perform_client_action(client_id, 'edit_transactions'))
      with check (public.can_perform_client_action(client_id, 'edit_transactions'));
    create policy gl_lines_delete_authorized
      on public.gl_posting_lines for delete to authenticated
      using (public.can_perform_client_action(client_id, 'delete_transactions'));
  end if;
end $$;

-- Hardened SECURITY DEFINER RPCs: post_balanced_gl_batch, void_posted_record, next_document_serial
do $$
begin
  if to_regclass('public.gl_journal_batches') is not null then
    execute $fn$
      create or replace function public.post_balanced_gl_batch(
        p_client_id text,
        p_source_type text,
        p_source_id text,
        p_posting_date date,
        p_reference text,
        p_memo text,
        p_lines jsonb
      )
      returns uuid
      language plpgsql
      security definer
      set search_path = public, pg_temp
      as $body$
      declare
        v_lock_date date;
        v_batch_id uuid;
        v_line jsonb;
        v_dr numeric(18,2) := 0;
        v_cr numeric(18,2) := 0;
      begin
        if auth.uid() is null then
          raise exception 'Authentication required';
        end if;

        if not public.can_perform_client_action(p_client_id, 'edit_transactions') then
          raise exception 'Access denied: edit_transactions permission required for client workspace %', p_client_id
            using errcode = '42501';
        end if;

        if to_regclass('public.accounting_period_locks') is not null then
          select lock_date into v_lock_date
          from public.accounting_period_locks
          where client_id = p_client_id;

          if v_lock_date is not null and p_posting_date <= v_lock_date then
            raise exception 'Accounting period is locked on or before %. Unlock the period before posting.', v_lock_date
              using errcode = '55000';
          end if;
        end if;

        if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
          raise exception 'A balanced GL batch requires at least 2 posting lines.';
        end if;

        for v_line in select * from jsonb_array_elements(p_lines) loop
          v_dr := v_dr + coalesce((v_line ->> 'debit')::numeric(18,2), 0);
          v_cr := v_cr + coalesce((v_line ->> 'credit')::numeric(18,2), 0);
        end loop;

        if abs(v_dr - v_cr) >= 0.01 or v_dr <= 0 then
          raise exception 'Unbalanced GL batch rejected: Debits (%) <> Credits (%)', v_dr, v_cr
            using errcode = '23514';
        end if;

        insert into public.gl_journal_batches (
          client_id, source_type, source_id, posting_date, reference, memo, created_by, updated_at
        )
        values (
          p_client_id, p_source_type, p_source_id, p_posting_date, p_reference, p_memo, auth.uid(), now()
        )
        on conflict (client_id, source_type, source_id)
        do update set
          posting_date = excluded.posting_date,
          reference = excluded.reference,
          memo = excluded.memo,
          updated_at = now()
        returning id into v_batch_id;

        delete from public.gl_posting_lines where batch_id = v_batch_id;

        insert into public.gl_posting_lines (
          batch_id, client_id, account_id, debit, credit, party_type, party_name, particulars
        )
        select
          v_batch_id,
          p_client_id,
          trim(line ->> 'account_id'),
          coalesce((line ->> 'debit')::numeric(18,2), 0),
          coalesce((line ->> 'credit')::numeric(18,2), 0),
          nullif(trim(coalesce(line ->> 'party_type', '')), ''),
          nullif(trim(coalesce(line ->> 'party_name', '')), ''),
          nullif(trim(coalesce(line ->> 'particulars', '')), '')
        from jsonb_array_elements(p_lines) as line;

        return v_batch_id;
      end;
      $body$;
      revoke all on function public.post_balanced_gl_batch(text, text, text, date, text, text, jsonb) from public;
      grant execute on function public.post_balanced_gl_batch(text, text, text, date, text, text, jsonb) to authenticated;
    $fn$;
  end if;

  if to_regprocedure('public.void_posted_record(text,text,text,text)') is not null then
    execute $fn$
      create or replace function public.void_posted_record(
        p_table text,
        p_client_id text,
        p_record_id text,
        p_reason text default 'Voided by user'
      )
      returns boolean
      language plpgsql
      security definer
      set search_path = public, pg_temp
      as $body$
      declare
        v_lock_date date;
        v_rec_date date;
        v_before jsonb;
        v_email text;
        v_reason text := coalesce(nullif(trim(p_reason), ''), 'Voided by user');
        v_updated integer := 0;
      begin
        if auth.uid() is null then
          raise exception 'Authentication required';
        end if;

        if not public.can_perform_client_action(p_client_id, 'delete_transactions') then
          raise exception 'Access denied: delete_transactions permission required for client workspace %', p_client_id
            using errcode = '42501';
        end if;

        if p_table not in ('sales', 'purchases', 'journal_vouchers', 'billing_invoices', 'debit_credit_memos') then
          raise exception 'Unsupported table for void_posted_record: %', p_table;
        end if;

        select coalesce(email, auth.uid()::text) into v_email
        from auth.users
        where id = auth.uid();

        if p_table = 'sales' then
          select to_jsonb(s), nullif(left(s.date::text, 10), '')::date into v_before, v_rec_date
          from public.sales s where s.client_id = p_client_id and s.id::text = p_record_id;
        elsif p_table = 'purchases' then
          select to_jsonb(p), nullif(left(p.date::text, 10), '')::date into v_before, v_rec_date
          from public.purchases p where p.client_id = p_client_id and p.id::text = p_record_id;
        elsif p_table = 'journal_vouchers' then
          select to_jsonb(j), nullif(left(j.date::text, 10), '')::date into v_before, v_rec_date
          from public.journal_vouchers j where j.client_id = p_client_id and j.id::text = p_record_id;
        elsif p_table = 'billing_invoices' then
          select to_jsonb(b), nullif(left(b.date::text, 10), '')::date into v_before, v_rec_date
          from public.billing_invoices b where b.client_id = p_client_id and b.id::text = p_record_id;
        elsif p_table = 'debit_credit_memos' and to_regclass('public.debit_credit_memos') is not null then
          select to_jsonb(m), nullif(left(m.date::text, 10), '')::date into v_before, v_rec_date
          from public.debit_credit_memos m where m.client_id = p_client_id and m.id::text = p_record_id;
        end if;

        if v_before is null then
          return false;
        end if;

        if to_regclass('public.accounting_period_locks') is not null and v_rec_date is not null then
          select lock_date into v_lock_date
          from public.accounting_period_locks
          where client_id = p_client_id;

          if v_lock_date is not null and v_rec_date <= v_lock_date then
            raise exception 'Cannot void % record dated % inside locked accounting period (locked through %).', p_table, v_rec_date, v_lock_date;
          end if;
        end if;

        execute format(
          'update public.%I
              set is_voided = true,
                  voided_at = now(),
                  voided_by = $1,
                  void_reason = $2
            where id::text = $3
              and client_id = $4
              and coalesce(is_voided, false) = false',
          p_table
        )
        using auth.uid(), v_reason, p_record_id, p_client_id;

        get diagnostics v_updated = row_count;

        if v_updated > 0 and to_regclass('public.audit_logs') is not null then
          insert into public.audit_logs (
            client_id, user_id, user_email, action, entity, entity_id,
            before_data, after_data, details, created_at
          ) values (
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
        end if;

        return v_updated > 0;
      end;
      $body$;
      revoke all on function public.void_posted_record(text, text, text, text) from public;
      grant execute on function public.void_posted_record(text, text, text, text) to authenticated;
    $fn$;
  end if;

  if to_regclass('public.document_sequences') is not null then
    execute $fn$
      create or replace function public.next_document_serial(
        p_client_id text,
        p_doc_type text,
        p_prefix text default null,
        p_year integer default extract(year from now())::integer,
        p_min_digits integer default 6
      )
      returns text
      language plpgsql
      security definer
      set search_path = public, pg_temp
      as $body$
      declare
        v_doc_type text := upper(trim(coalesce(p_doc_type, '')));
        v_prefix text := upper(trim(coalesce(nullif(p_prefix, ''), v_doc_type)));
        v_year integer := coalesce(p_year, extract(year from now())::integer);
        v_digits integer := greatest(coalesce(p_min_digits, 6), 6);
        v_next bigint;
      begin
        if auth.uid() is null then
          raise exception 'Authentication required';
        end if;

        if not public.can_perform_client_action(p_client_id, 'edit_transactions') then
          raise exception 'Access denied: edit_transactions permission required for client workspace %', p_client_id
            using errcode = '42501';
        end if;

        if v_doc_type = '' then
          raise exception 'p_doc_type is required (e.g., SI, JV, CV, CM, DM)';
        end if;

        insert into public.document_sequences (client_id, doc_type, fiscal_year, last_number, updated_at)
        values (p_client_id, v_doc_type, v_year, 1, now())
        on conflict (client_id, doc_type, fiscal_year)
        do update set
          last_number = public.document_sequences.last_number + 1,
          updated_at = now()
        returning last_number into v_next;

        return format('%s-%s-%s', v_prefix, v_year, lpad(v_next::text, v_digits, '0'));
      end;
      $body$;
      revoke all on function public.next_document_serial(text, text, text, integer, integer) from public;
      grant execute on function public.next_document_serial(text, text, text, integer, integer) to authenticated;
    $fn$;
  end if;
end $$;

notify pgrst, 'reload schema';

-- ============================================================================
-- PART C: Taxpayer-category pricing for Business workspaces
--   Category = owner's PRIMARY (oldest) client: taxpayer_classification x vat_registration_type
--     Individual Non-VAT x0.80 | Individual VAT x1.00 | Non-Individual Non-VAT x1.00 | Non-Individual VAT x1.30
--   Unknown classification => x1.00. Practice/Accountant plans and the storage pack are NOT scaled.
--   Mirrors src/lib/modules.ts (taxpayerPriceMultiplier / scaleMonthlyPrice).
-- ============================================================================
create or replace function public.owner_price_multiplier(p_owner uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_class text;
  v_vat text;
  v_is_vat boolean;
begin
  if p_owner is null then return 1; end if;
  select lower(trim(coalesce(c.taxpayer_classification, ''))), lower(trim(coalesce(c.vat_registration_type, 'vat')))
    into v_class, v_vat
  from public.clients c
  where c.user_id = p_owner
  order by c.created_at asc, c.id asc
  limit 1;

  if v_class is null or v_class not in ('individual', 'non-individual') then
    return 1;
  end if;
  v_is_vat := v_vat in ('vat', 'zero-rated');
  if v_class = 'individual' then
    return case when v_is_vat then 1.0 else 0.8 end;
  end if;
  return case when v_is_vat then 1.3 else 1.0 end;
end;
$$;
revoke all on function public.owner_price_multiplier(uuid) from public;

create or replace function public.expected_payment_amount_for_owner(
  p_plan text,
  p_modules text[],
  p_cycle text,
  p_owner uuid
)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_plan text := lower(trim(coalesce(p_plan, '')));
  v_cycle_mult numeric := case when lower(trim(coalesce(p_cycle, 'monthly'))) = 'annual' then 10 else 1 end;
  v_base numeric := public.expected_payment_amount(p_plan, p_modules, p_cycle);
  v_role text;
  v_mult numeric;
begin
  if v_base is null or v_base <= 0 then
    return v_base;
  end if;
  if v_plan in ('storage_10gb', 'practice_starter', 'practice', 'practice_pro', 'firm_unlimited') then
    return v_base;
  end if;
  select lower(coalesce(user_role, '')) into v_role from public.profiles where id = p_owner;
  if v_role in ('accountant', 'bookkeeper') then
    return v_base;
  end if;
  v_mult := public.owner_price_multiplier(p_owner);
  if v_mult = 1 then
    return v_base;
  end if;
  return round((v_base / v_cycle_mult) * v_mult) * v_cycle_mult;
end;
$$;
revoke all on function public.expected_payment_amount_for_owner(text, text[], text, uuid) from public;

-- Category cannot be flipped to a cheaper tier while a paid plan is active (non-admin).
create or replace function public.lock_primary_client_price_category()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_primary text;
begin
  if auth.uid() is null
     or coalesce(current_setting('app.account_deletion', true), '') = 'true'
     or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') then
    return new;
  end if;
  if new.taxpayer_classification is not distinct from old.taxpayer_classification
     and new.vat_registration_type is not distinct from old.vat_registration_type then
    return new;
  end if;
  select c.id into v_primary from public.clients c
   where c.user_id = old.user_id order by c.created_at asc, c.id asc limit 1;
  if v_primary = old.id and exists (
       select 1 from public.account_modules m where m.user_id = old.user_id and m.expires_at > now()
     ) then
    raise exception 'Taxpayer classification and VAT status of your primary workspace are locked while a paid plan is active (they determine your plan pricing). Contact support to change them.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

do $$
begin
  if to_regclass('public.clients') is not null then
    drop trigger if exists trg_lock_primary_client_price_category on public.clients;
    create trigger trg_lock_primary_client_price_category
      before update on public.clients
      for each row execute function public.lock_primary_client_price_category();
  end if;
end $$;
