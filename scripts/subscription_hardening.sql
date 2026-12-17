-- ============================================================================
-- CAPOTBOOKS Subscription Hardening + Accountant-First Pricing Migration (v3)
-- Run in Supabase -> SQL Editor AFTER scripts/modules_entitlements.sql.
-- 100% Idempotent: safe to re-run on fresh or existing production databases.
--
-- Security & Monetization Defenses Enforced in Database:
--   1. Profile billing/role column lock on BEFORE INSERT OR UPDATE (blocks
--      both initial PostgREST INSERT self-promotion and UPDATE tampering — C-03)
--   2. Business Owner strictly capped at 1 workspace (Free, Trial, and Paid)
--   3. Anti-delete-and-swap client slot tracking (TEXT client_id matching
--      public.clients.id — H-01, 30-day rolling slot cap)
--   4. Active workspace seat-rank writability enforcement across all financial
--      & file tables (blocks 10-trial-clients + single ₱249 module exploit — H-04)
--   5. Free Core 30 tx/month cap across public.sales + public.purchases and
--      paid-table / file-upload locks on actual CAPOTBOOKS tables (H-02)
--   6. Expiring High-Volume Storage Pack (+10 GB, GB-second conserved stacking)
--   7. Hardened approve_payment_request() & expected_payment_amount(): blocks
--      bundle+extra-module underpayment smuggling, blocks legacy ₱0/null-module
--      bypass, and tracks annual_expires_at separately from 30-day renewals (H-03)
--   8. Permanent TIN & normalized email trial-burning (survives account deletion)
-- ============================================================================

-- 1. Columns & tracking tables -----------------------------------------------
alter table public.profiles add column if not exists active_bundle text;
alter table public.profiles add column if not exists workspace_limit int default 1;
alter table public.profiles add column if not exists extra_storage_gb int default 0;
alter table public.profiles add column if not exists extra_storage_expires_at timestamptz;
alter table public.account_modules add column if not exists billing_cycle text not null default 'monthly';
alter table public.account_modules add column if not exists annual_expires_at timestamptz;

-- Backfill annual_expires_at for any pre-existing legitimate annual module rows
update public.account_modules
   set annual_expires_at = expires_at
 where billing_cycle = 'annual'
   and annual_expires_at is null
   and expires_at > now();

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

-- Track created client workspaces (H-01: client_id MUST be TEXT to match public.clients.id)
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

-- 1b. Monotonic monthly Free Core transaction counter (prevents delete-and-reinsert quota recycling)
create table if not exists public.monthly_free_tx_usage (
  owner_user_id uuid not null,
  year_month text not null,
  tx_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (owner_user_id, year_month)
);
alter table public.monthly_free_tx_usage enable row level security;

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

-- 2b. Centralized Developer/Admin check (matches AuthContext DEVELOPER_EMAIL + profiles.role)
create or replace function public.is_developer_or_admin(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select p_uid is not null and (
    exists (
      select 1 from public.profiles p
      where p.id = p_uid and lower(coalesce(p.role, '')) in ('admin', 'developer', 'dev')
    )
    or exists (
      select 1 from auth.users u
      where u.id = p_uid and lower(trim(coalesce(u.email, ''))) = 'thugz.gerald13@gmail.com'
    )
  );
$$;
revoke all on function public.is_developer_or_admin(uuid) from public;
grant execute on function public.is_developer_or_admin(uuid) to authenticated;

-- Ensure the developer profile is marked admin and excluded from trial tracking
do $$
begin
  perform set_config('capot.allow_billing_update', '1', true);
  update public.profiles p
     set role = 'admin',
         trial_started_at = null,
         trial_ends_at = null
    from auth.users u
   where u.id = p.id
     and lower(trim(coalesce(u.email, ''))) = 'thugz.gerald13@gmail.com';

  delete from public.used_trial_emails
   where normalized_email = public.normalize_trial_email('thugz.gerald13@gmail.com');
end $$;

-- 3. C-03: Lock sensitive billing & role columns on BEFORE INSERT OR UPDATE --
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

  v_is_admin := public.is_developer_or_admin(v_uid);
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

  -- TG_OP = 'UPDATE': block non-admins from mutating billing/admin fields directly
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

  -- Allow choosing user_role ONCE during onboarding (owner/accountant/bookkeeper only), then lock it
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

-- 4. Helper: does an account owner have any active paid entitlement or trial?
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

  v_is_admin := public.is_developer_or_admin(p_owner);
  select trial_ends_at, subscription_plan, subscription_status, subscription_expires_at
    into v_trial_end, v_plan, v_status, v_plan_exp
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

-- 4b. Granular per-module entitlement check (prevents buying a single ₱249 module to unlock all paid tables)
create or replace function public.owner_has_module(p_owner uuid, p_module text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_mod text := lower(trim(coalesce(p_module, '')));
  v_is_admin boolean;
  v_role text;
  v_trial_end timestamptz;
  v_plan text;
  v_status text;
  v_plan_exp timestamptz;
  v_has_mod boolean;
begin
  if p_owner is null or v_mod = '' then
    return false;
  end if;

  v_is_admin := public.is_developer_or_admin(p_owner);
  if coalesce(v_is_admin, false) then
    return true;
  end if;

  select lower(coalesce(user_role, '')), trial_ends_at, subscription_plan, subscription_status, subscription_expires_at
    into v_role, v_trial_end, v_plan, v_status, v_plan_exp
  from public.profiles
  where id = p_owner;

  -- Accountant-First guard: compliance is never unlocked for Business Owners, even during trial
  if v_mod = 'compliance' and v_role not in ('accountant', 'bookkeeper') then
    return false;
  end if;

  if v_trial_end is not null and v_trial_end > now() then
    return true;
  end if;

  select exists (
    select 1 from public.account_modules m
    where m.user_id = p_owner
      and m.module = v_mod
      and m.expires_at > now()
  ) into v_has_mod;

  if coalesce(v_has_mod, false) then
    return true;
  end if;

  -- Legacy plan compatibility
  if v_plan in ('starter', 'pro', 'enterprise')
     and coalesce(v_status, 'active') = 'active'
     and (v_plan_exp is null or v_plan_exp > now()) then
    return true;
  end if;

  return false;
end;
$$;
revoke all on function public.owner_has_module(uuid, text) from public;
grant execute on function public.owner_has_module(uuid, text) to authenticated;

-- 5. Helper: resolve effective workspace cap for an account owner ------------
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
  v_is_admin := public.is_developer_or_admin(p_owner);
  select lower(coalesce(user_role, '')), trial_ends_at,
         lower(coalesce(active_bundle, '')), subscription_plan, subscription_status, subscription_expires_at
    into v_role, v_trial_end, v_bundle, v_plan, v_status, v_plan_exp
  from public.profiles where id = p_owner;

  if coalesce(v_is_admin, false) then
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

  if not v_has_paid
     and v_plan in ('starter', 'pro', 'enterprise')
     and coalesce(v_status, 'active') = 'active'
     and (v_plan_exp is null or v_plan_exp > now()) then
    v_has_paid := true;
  end if;

  -- Accountant/Bookkeeper during active trial -> up to 3 workspaces (firm + 2 sample clients)
  -- Unlock 10 / 30 / Unlimited on paid Practice Starter / Practice Pro / Firm Unlimited.
  if not v_has_paid and v_trial_end is not null and v_trial_end > now() then
    return 3;
  end if;

  -- Expired Free Core -> 1 workspace
  if not v_has_paid then
    return 1;
  end if;

  -- H-04 defense: Practice multi-client tiers require ALL 6 Practice modules active.
  -- Buying a single ₱249 module after a Practice plan expires drops workspace cap to 1.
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

-- 5b. Helper: resolve effective pooled storage cap in GB (fixes sticky active_bundle)
create or replace function public.get_owner_storage_limit_gb(p_owner uuid)
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_is_admin boolean;
  v_bundle text;
  v_extra_gb int;
  v_extra_exp timestamptz;
  v_has_all_practice_mods boolean;
  v_base_gb int := 2;
begin
  if p_owner is null then
    return 2;
  end if;

  v_is_admin := public.is_developer_or_admin(p_owner);
  if coalesce(v_is_admin, false) then
    return null; -- unlimited
  end if;

  select lower(coalesce(active_bundle, '')),
         coalesce(extra_storage_gb, 0),
         extra_storage_expires_at
    into v_bundle, v_extra_gb, v_extra_exp
  from public.profiles
  where id = p_owner;

  -- Practice pooled storage tiers (10 / 25 / 50 GB) require all 6 Practice modules active
  select (count(distinct m.module) >= 6) into v_has_all_practice_mods
  from public.account_modules m
  where m.user_id = p_owner
    and m.expires_at > now()
    and m.module in ('accounting_books','reports','billing','inventory','team','compliance');

  if coalesce(v_has_all_practice_mods, false) then
    v_base_gb := case v_bundle
      when 'firm_unlimited'   then 50
      when 'practice_pro'     then 25
      when 'practice_starter' then 10
      when 'practice'         then 10
      else 2
    end;
  end if;

  return v_base_gb
    + case when v_extra_exp is not null and v_extra_exp > now() then greatest(0, v_extra_gb) else 0 end;
end;
$$;
revoke all on function public.get_owner_storage_limit_gb(uuid) from public;
grant execute on function public.get_owner_storage_limit_gb(uuid) to authenticated;

-- 5c. Helper: resolve active team staff seat cap per plan tier
create or replace function public.get_owner_team_seat_limit(p_owner uuid)
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_is_admin boolean;
  v_bundle text;
  v_trial_end timestamptz;
  v_plan text;
  v_status text;
  v_plan_exp timestamptz;
  v_has_team_mod boolean;
  v_has_all_practice_mods boolean;
begin
  if p_owner is null then
    return 0;
  end if;

  v_is_admin := public.is_developer_or_admin(p_owner);
  if coalesce(v_is_admin, false) then
    return null; -- unlimited
  end if;

  select lower(coalesce(active_bundle, '')), trial_ends_at,
         subscription_plan, subscription_status, subscription_expires_at
    into v_bundle, v_trial_end, v_plan, v_status, v_plan_exp
  from public.profiles
  where id = p_owner;

  select (count(distinct m.module) >= 6) into v_has_all_practice_mods
  from public.account_modules m
  where m.user_id = p_owner
    and m.expires_at > now()
    and m.module in ('accounting_books','reports','billing','inventory','team','compliance');

  if coalesce(v_has_all_practice_mods, false) then
    if v_bundle = 'firm_unlimited' then
      return 25;
    elsif v_bundle = 'practice_pro' then
      return 10;
    elsif v_bundle in ('practice_starter', 'practice') then
      return 3;
    end if;
  end if;

  if v_plan = 'enterprise'
     and coalesce(v_status, 'active') = 'active'
     and (v_plan_exp is null or v_plan_exp > now()) then
    return 10;
  end if;

  select exists (
    select 1 from public.account_modules m
    where m.user_id = p_owner
      and m.module = 'team'
      and m.expires_at > now()
  ) into v_has_team_mod;

  if coalesce(v_has_team_mod, false)
     or (v_trial_end is not null and v_trial_end > now()) then
    return 3;
  end if;

  return 0;
end;
$$;
revoke all on function public.get_owner_team_seat_limit(uuid) from public;
grant execute on function public.get_owner_team_seat_limit(uuid) to authenticated;

-- 6. H-03: Hardened server-side expected catalog amount helper ---------------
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

  if v_plan in ('essentials', 'retail', 'business_pro', 'practice_starter', 'practice', 'practice_pro', 'firm_unlimited') then
    if v_plan = 'essentials' then
      v_base_monthly := 699;
      v_bundle_mods := array['accounting_books','reports','billing'];
    elsif v_plan = 'retail' then
      v_base_monthly := 949;
      v_bundle_mods := array['accounting_books','reports','billing','inventory'];
    elsif v_plan = 'business_pro' then
      v_base_monthly := 1299;
      v_bundle_mods := array['accounting_books','reports','billing','inventory','team'];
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

    -- H-03 fix: charge full a-la-carte price for any extra modules smuggled alongside a bundle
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

  -- Custom a-la-carte selection (must include at least 1 valid module)
  if p_modules is null or coalesce(array_length(p_modules, 1), 0) = 0 then
    return -1; -- Rejects legacy/unknown null-module requests so they cannot bypass at ₱0
  end if;

  -- Role-arbitrage defense: Tax & Compliance ('compliance') is exclusive to Practice bundles
  -- (Practice Starter / Practice Pro / Firm Unlimited) and cannot be bought standalone a-la-carte.
  if 'compliance' = any (p_modules) then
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

  -- Apply bundle discount only for Business operational bundles on custom selections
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

-- 6b. Taxpayer-matrix price multiplier & owner-aware expected catalog price --
-- Mirrors src/lib/modules.ts (taxpayerPriceMultiplier / matrixPriceMultiplier / scaleMonthlyPrice):
--   Base: Individual Non-VAT x0.80 | Individual VAT x1.00 | Non-Individual Non-VAT x1.00 | Non-Individual VAT x1.20
--   EOPT Tier: micro x1.00 | small x1.15 | medium x1.40 | large x1.75
--   Practice/Accountant plans and storage_10gb are NOT scaled.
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
  v_tier text;
  v_is_vat boolean;
  v_base_mult numeric := 1.0;
  v_tier_mult numeric := 1.0;
begin
  if p_owner is null then return 1; end if;
  select lower(trim(coalesce(c.taxpayer_classification, ''))),
         lower(trim(coalesce(c.vat_registration_type, 'vat'))),
         lower(trim(coalesce(c.taxpayer_tier, 'micro')))
    into v_class, v_vat, v_tier
  from public.clients c
  where c.user_id = p_owner
  order by c.created_at asc, c.id asc
  limit 1;

  if v_class in ('individual', 'non-individual') then
    v_is_vat := v_vat in ('vat', 'zero-rated');
    if v_class = 'individual' then
      v_base_mult := case when v_is_vat then 1.0 else 0.8 end;
    else
      v_base_mult := case when v_is_vat then 1.2 else 1.0 end;
    end if;
  end if;

  v_tier_mult := case v_tier
    when 'small'  then 1.15
    when 'medium' then 1.40
    when 'large'  then 1.75
    else 1.0
  end;

  return round((v_base_mult * v_tier_mult)::numeric, 4);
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

-- 6c. Lock primary workspace price-category downgrades (prevents flipping Corp VAT -> Indiv Non-VAT before paying/renewing)
create or replace function public.lock_primary_client_price_category()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_primary text;
  v_old_mult numeric;
  v_new_mult numeric;
  v_locked boolean := false;
begin
  if auth.uid() is null
     or coalesce(current_setting('app.account_deletion', true), '') = 'true'
     or public.is_developer_or_admin(auth.uid()) then
    return new;
  end if;

  if new.taxpayer_classification is not distinct from old.taxpayer_classification
     and new.vat_registration_type is not distinct from old.vat_registration_type then
    return new;
  end if;

  select c.id into v_primary
  from public.clients c
  where c.user_id = old.user_id
  order by c.created_at asc, c.id asc
  limit 1;

  if v_primary is distinct from old.id then
    return new;
  end if;

  v_old_mult := case
    when lower(trim(coalesce(old.taxpayer_classification, ''))) = 'individual'
      then case when lower(trim(coalesce(old.vat_registration_type, 'vat'))) in ('vat', 'zero-rated') then 1.0 else 0.8 end
    when lower(trim(coalesce(old.taxpayer_classification, ''))) = 'non-individual'
      then case when lower(trim(coalesce(old.vat_registration_type, 'vat'))) in ('vat', 'zero-rated') then 1.3 else 1.0 end
    else 1.0
  end;

  v_new_mult := case
    when lower(trim(coalesce(new.taxpayer_classification, ''))) = 'individual'
      then case when lower(trim(coalesce(new.vat_registration_type, 'vat'))) in ('vat', 'zero-rated') then 1.0 else 0.8 end
    when lower(trim(coalesce(new.taxpayer_classification, ''))) = 'non-individual'
      then case when lower(trim(coalesce(new.vat_registration_type, 'vat'))) in ('vat', 'zero-rated') then 1.3 else 1.0 end
    else 1.0
  end;

  -- Allow legitimate upgrades (e.g. Non-VAT -> VAT or Individual -> Non-Individual),
  -- but block downgrades once the owner has an active plan, pending/approved payment, or recorded tx.
  if v_new_mult >= v_old_mult then
    return new;
  end if;

  select (
    exists (select 1 from public.account_modules m where m.user_id = old.user_id and m.expires_at > now())
    or exists (select 1 from public.payment_requests pr where pr.user_id = old.user_id and pr.status in ('pending', 'approved'))
    or exists (select 1 from public.sales s where s.client_id = old.id)
    or exists (select 1 from public.purchases p where p.client_id = old.id)
  ) into v_locked;

  if coalesce(v_locked, false) then
    raise exception 'Taxpayer classification and VAT status on your primary workspace cannot be downgraded to a lower pricing tier after recording transactions or submitting payment. Contact support to request a verified change.'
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

-- 7. Updated get_my_entitlements() (tracks true annual_expires_at window) ----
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

  v_is_admin := public.is_developer_or_admin(v_uid);

  -- Start the 14-day trial once, server-side, for non-admin account owners with a chosen role.
  if not v_is_admin and not v_member and v_trial_start is null and v_role <> '' then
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

  -- H-03 fix: billing_cycle is 'annual' ONLY while paid annual_expires_at > now()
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

  v_storage_gb := public.get_owner_storage_limit_gb(v_owner);

  return jsonb_build_object(
    'trial_started_at', case when v_is_admin then null else v_trial_start end,
    'trial_ends_at',    case when v_is_admin then null else v_trial_end end,
    'modules',          v_mods,
    'is_team_member',   v_member,
    'is_admin',         v_is_admin,
    'max_workspaces',   v_max_ws,
    'storage_limit_gb', case when v_is_admin then null else v_storage_gb end,
    'active_bundle',    case when v_is_admin then null else v_bundle end,
    'server_now',       now()
  );
end;
$$;
revoke all on function public.get_my_entitlements() from public;
grant execute on function public.get_my_entitlements() to authenticated;

-- 8. Hardened approve_payment_request() (H-03) -------------------------------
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
  if not public.is_developer_or_admin(auth.uid()) then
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

  -- Strict server-side catalog price check (rejects unpriced/legacy null-module bypasses where v_expected <= 0)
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
      -- Fresh +10 GB pack
      update public.profiles
         set extra_storage_gb = 10,
             extra_storage_expires_at = now() + v_interval
       where id = v_req.user_id;
    elsif v_old_gb = 10 and v_old_exp <= now() + interval '7 days' then
      -- Early renewal of single +10 GB pack within 7 days of expiry
      update public.profiles
         set extra_storage_gb = 10,
             extra_storage_expires_at = v_old_exp + v_interval
       where id = v_req.user_id;
    else
      -- Stacking an additional +10 GB pack: conserve exact paid GB-seconds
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
      when 'business_pro'     then array['accounting_books','reports','billing','inventory','team']
      when 'practice_starter' then array['accounting_books','reports','billing','inventory','team','compliance']
      when 'practice'         then array['accounting_books','reports','billing','inventory','team','compliance']
      when 'practice_pro'     then array['accounting_books','reports','billing','inventory','team','compliance']
      when 'firm_unlimited'   then array['accounting_books','reports','billing','inventory','team','compliance']
      else array[]::text[]
    end;

    -- Build deduplicated final module set (canonical bundle modules + any priced extras)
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

    -- Accountant-First guard
    if v_user_role not in ('accountant', 'bookkeeper')
       and ('compliance' = any (v_final_mods) or v_plan in ('practice_starter', 'practice_pro', 'firm_unlimited', 'practice')) then
      raise exception 'Compliance and Practice bundles are reserved for Accountant / Bookkeeper accounts.';
    end if;

    -- Practice-bundle exclusivity guard: 'compliance' cannot be purchased standalone a-la-carte
    if 'compliance' = any (v_final_mods)
       and v_plan not in ('practice_starter', 'practice', 'practice_pro', 'firm_unlimited') then
      raise exception 'Tax & Compliance is exclusive to Accounting Firm & Bookkeeper Practice bundles (Practice Starter, Practice Pro, or Firm Unlimited).';
    end if;

    -- Dependency guard: reports and compliance always require accounting_books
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
             when v_plan in ('essentials','retail','business_pro','practice_starter','practice','practice_pro','firm_unlimited') then v_plan
             else active_bundle
           end,
           workspace_limit = case
             when v_plan in ('essentials','retail','business_pro','practice_starter','practice','practice_pro','firm_unlimited') then v_ws_limit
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

-- 9. H-01: Workspace cap + anti-delete-and-swap 30-day rolling slot check ----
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
  values (v_owner, new.id::text, now())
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

-- 10. H-02 & H-04: Workspace seat-rank writability + Free Core 30 tx/month cap
--     Attached to actual CAPOTBOOKS tables (sales, purchases, billing_invoices,
--     journal_vouchers, debit_credit_memos, check_vouchers, miscellaneous_payments,
--     inventory_items, inventory_movements, app_files).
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
  v_req_module text;
  v_ym text;
  v_surviving_count int;
  v_tracked_count int;
  v_monthly_count int;
  v_caller_limit int;
  v_caller_active_ws int;
  v_caller_rolling_ws int;
  v_caller_already_slotted boolean;
  v_storage_gb int;
  v_used_bytes bigint;
  v_new_bytes bigint;
begin
  if v_uid is null or coalesce(current_setting('app.account_deletion', true), '') = 'true' then
    return new;
  end if;

  if public.is_developer_or_admin(v_uid) then
    return new;
  end if;

  select c.user_id, c.created_at
    into v_client_owner, v_client_created_at
  from public.clients c
  where c.id = v_client_id;

  if v_client_owner is null then
    return new;
  end if;

  -- H-04 & H-02: Enforce active workspace seat cap on ALL workspaces owned by v_client_owner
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

  -- Map table to required paid module (NULL for core sales/purchases and app_files)
  v_req_module := case tg_table_name
    when 'billing_invoices'        then 'billing'
    when 'journal_vouchers'        then 'accounting_books'
    when 'journal_voucher_lines'   then 'accounting_books'
    when 'journal_entries'         then 'accounting_books'
    when 'debit_credit_memos'      then 'accounting_books'
    when 'check_vouchers'          then 'accounting_books'
    when 'miscellaneous_payments'  then 'accounting_books'
    when 'supplier_advances'       then 'accounting_books'
    when 'withholding_tax_entries' then 'accounting_books'
    when 'asset_lapsing_schedule'  then 'accounting_books'
    when 'bank_accounts'           then 'accounting_books'
    when 'inventory_items'         then 'inventory'
    when 'inventory_movements'     then 'inventory'
    when 'payroll_records'         then 'team'
    else null
  end;

  v_caller_owner := public.entitlement_owner(v_uid);

  -- Branch A: Workspace owner holds an active paid plan or trial
  if public.owner_has_active_paid_or_trial(v_client_owner) then
    -- Granular per-module check: prevent a single ₱249 module from unlocking unrelated paid tables
    if v_req_module is not null and not public.owner_has_module(v_client_owner, v_req_module) then
      if not (
        v_caller_owner is distinct from v_client_owner
        and public.owner_has_module(v_caller_owner, v_req_module)
        and (public.get_owner_workspace_limit(v_caller_owner) is null or public.get_owner_workspace_limit(v_caller_owner) > 1)
      ) then
        raise exception 'The % module is required to modify this record. Activate it in Plan & Billing.',
          v_req_module
          using errcode = 'P0001';
      end if;
    end if;

    -- Enforce server-side pooled storage byte quota on app_files INSERT
    if tg_table_name = 'app_files' and tg_op = 'INSERT' then
      v_storage_gb := public.get_owner_storage_limit_gb(v_client_owner);
      if v_storage_gb is not null then
        select coalesce(sum(coalesce(af.size, 0)), 0) into v_used_bytes
        from public.app_files af
        join public.clients c on c.id = af.client_id
        where c.user_id = v_client_owner;

        v_new_bytes := greatest(0, coalesce(new.size, 0));
        if (v_used_bytes + v_new_bytes) > (v_storage_gb::bigint * 1024 * 1024 * 1024) then
          raise exception 'Cloud storage quota exceeded (% GB included). Upgrade your plan or add a +10 GB High-Volume Storage Pack in Plan & Billing.',
            v_storage_gb
            using errcode = 'P0001';
        end if;
      end if;
    end if;
    return new;
  end if;

  -- Branch B: Shared-client anti-free-ride guard for external Practice Accountant/Bookkeeper
  if v_caller_owner is distinct from v_client_owner
     and public.owner_has_active_paid_or_trial(v_caller_owner) then
    v_caller_limit := public.get_owner_workspace_limit(v_caller_owner);
    if v_caller_limit is null or v_caller_limit > 1 then
      if v_req_module is not null and not public.owner_has_module(v_caller_owner, v_req_module) then
        raise exception 'The % module is required to modify this record. Activate it in Plan & Billing.',
          v_req_module
          using errcode = 'P0001';
      end if;

      if v_caller_limit is not null then
        select exists (
          select 1 from public.workspace_slot_usage wsu
          where wsu.owner_user_id = v_caller_owner
            and wsu.client_id = v_client_id
            and wsu.created_at >= now() - interval '30 days'
        ) into v_caller_already_slotted;

        if not coalesce(v_caller_already_slotted, false) then
          select count(*) into v_caller_active_ws
          from public.clients c
          where c.user_id = v_caller_owner;

          select count(*) into v_caller_rolling_ws
          from public.workspace_slot_usage wsu
          where wsu.owner_user_id = v_caller_owner
            and wsu.created_at >= now() - interval '30 days';

          if greatest(v_caller_active_ws, v_caller_rolling_ws) >= v_caller_limit then
            raise exception 'Practice client slot limit reached (% of % used in the current 30-day window, including covered shared clients). Upgrade your Practice plan in Plan & Billing.',
              greatest(v_caller_active_ws, v_caller_rolling_ws), v_caller_limit
              using errcode = 'P0001';
          end if;

          insert into public.workspace_slot_usage (owner_user_id, client_id, created_at)
          values (v_caller_owner, v_client_id, now())
          on conflict (owner_user_id, client_id) do update
            set created_at = now();
        end if;
      end if;

      if tg_table_name = 'app_files' and tg_op = 'INSERT' then
        v_storage_gb := public.get_owner_storage_limit_gb(v_caller_owner);
        if v_storage_gb is not null then
          select coalesce(sum(coalesce(af.size, 0)), 0) into v_used_bytes
          from public.app_files af
          join public.clients c on c.id = af.client_id
          where c.user_id = v_caller_owner
             or af.client_id = v_client_id
             or af.client_id in (
               select wsu.client_id
               from public.workspace_slot_usage wsu
               where wsu.owner_user_id = v_caller_owner
                 and wsu.created_at >= now() - interval '30 days'
             );

          v_new_bytes := greatest(0, coalesce(new.size, 0));
          if (v_used_bytes + v_new_bytes) > (v_storage_gb::bigint * 1024 * 1024 * 1024) then
            raise exception 'Practice cloud storage quota exceeded (% GB included). Upgrade your plan or add a +10 GB High-Volume Storage Pack in Plan & Billing.',
              v_storage_gb
              using errcode = 'P0001';
          end if;
        end if;
      end if;

      return new;
    end if;
  end if;

  -- Branch C: Account is on Free Core (expired trial, 0 active paid modules)
  if tg_table_name = 'app_files' then
    raise exception 'Cloud file & receipt storage requires an active trial or paid plan. Upgrade in Plan & Billing.'
      using errcode = 'P0001';
  end if;

  if v_req_module is not null then
    raise exception 'This module (%) requires an active subscription. Upgrade in Plan & Billing.',
      v_req_module
      using errcode = 'P0001';
  end if;

  if tg_table_name in ('sales', 'purchases') then
    -- Block new/replaced receipt attachments on Free Core (0 GB storage) using actual schema.sql columns,
    -- while allowing same-month typo edits that leave an existing trial/paid attachment untouched.
    if (
      nullif(trim(coalesce(to_jsonb(new)->>'attachment_storage_path', '')), '') is not null
      or nullif(trim(coalesce(to_jsonb(new)->>'attachment_name', '')), '') is not null
      or nullif(trim(coalesce(to_jsonb(new)->>'attachment_url', '')), '') is not null
      or coalesce((to_jsonb(new)->>'attachment_size')::bigint, 0) > 0
    ) and (
      tg_op = 'INSERT'
      or (to_jsonb(new)->>'attachment_storage_path') is distinct from (to_jsonb(old)->>'attachment_storage_path')
      or (to_jsonb(new)->>'attachment_name') is distinct from (to_jsonb(old)->>'attachment_name')
      or (to_jsonb(new)->>'attachment_url') is distinct from (to_jsonb(old)->>'attachment_url')
      or coalesce((to_jsonb(new)->>'attachment_size')::bigint, 0) > coalesce((to_jsonb(old)->>'attachment_size')::bigint, 0)
    ) then
      raise exception 'Receipt attachments require an active trial or paid plan. Upgrade in Plan & Billing.'
        using errcode = 'P0001';
    end if;

    -- Prevent Free Core row recycling by overwriting transactions created in prior calendar months
    if tg_op = 'UPDATE' and old.created_at < date_trunc('month', now()) then
      raise exception 'Free Core accounts cannot edit transactions from prior months. Upgrade in Plan & Billing to modify historical records.'
        using errcode = 'P0001';
    end if;

    if tg_op = 'INSERT' then
      v_ym := to_char(now() at time zone 'Asia/Manila', 'YYYY-MM');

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
      ) into v_surviving_count;

      select coalesce(m.tx_count, 0) into v_tracked_count
      from public.monthly_free_tx_usage m
      where m.owner_user_id = v_client_owner
        and m.year_month = v_ym;

      v_monthly_count := greatest(coalesce(v_surviving_count, 0), coalesce(v_tracked_count, 0));

      if v_monthly_count >= 30 then
        raise exception 'Free Core limit reached (30 transactions/month across Income & Purchases). Upgrade in Plan & Billing for unlimited recording.'
          using errcode = 'P0001';
      end if;

      insert into public.monthly_free_tx_usage (owner_user_id, year_month, tx_count, updated_at)
      values (v_client_owner, v_ym, v_monthly_count + 1, now())
      on conflict (owner_user_id, year_month) do update
        set tx_count = greatest(monthly_free_tx_usage.tx_count, v_monthly_count) + 1,
            updated_at = now();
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
    'sales', 'purchases', 'billing_invoices',
    'journal_vouchers', 'journal_voucher_lines', 'journal_entries',
    'debit_credit_memos', 'check_vouchers', 'miscellaneous_payments',
    'supplier_advances', 'withholding_tax_entries', 'asset_lapsing_schedule', 'bank_accounts',
    'inventory_items', 'inventory_movements', 'payroll_records', 'app_files'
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

-- 11. DB Trigger: Permanent 9-digit TIN trial-farming prevention -------------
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
  v_owner_role text;
  v_has_paid boolean;
  v_first_established boolean;
begin
  if v_owner is null then
    return new;
  end if;

  v_is_admin := public.is_developer_or_admin(v_owner);
  if coalesce(v_is_admin, false) then
    return new;
  end if;

  select lower(coalesce(p.user_role, '')) into v_owner_role
  from public.profiles p where p.id = v_owner;

  v_tin := left(regexp_replace(coalesce(new.tin, ''), '\D', '', 'g'), 9);

  -- Reject obvious placeholder TINs for Business Owners so they cannot farm unlimited 14-day trials
  if length(v_tin) >= 9
     and (v_tin ~ '^(\d)\1{8}$' or v_tin in ('123456789', '987654321', '012345678')) then
    if v_owner_role not in ('accountant', 'bookkeeper') then
      raise exception 'Please enter a valid 9-digit BIR TIN (placeholder TINs such as 000-000-000 or 123-456-789 are not allowed).'
        using errcode = 'P0001';
    end if;
    return new;
  end if;

  if length(v_tin) < 9 then
    return new;
  end if;

  -- For Accountant / Bookkeeper accounts, only check TIN trial-burning on their own
  -- primary workspace (first client), not when onboarding external clients whose
  -- Business Owners previously trialed CAPOTBOOKS.
  if v_owner_role in ('accountant', 'bookkeeper')
     and exists (
       select 1 from public.clients c
       where c.user_id = v_owner and c.id is distinct from new.id
     ) then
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
    -- M-01 anti-TIN-squatting: only expire v_owner's trial if the first claimant
    -- genuinely used the product (>= 5 recorded transactions) or holds a paid plan.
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

      if not coalesce(v_has_paid, false) then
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

do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'clients') then
    drop trigger if exists trg_prevent_trial_tin_farming on public.clients;
    create trigger trg_prevent_trial_tin_farming
      before insert or update of tin on public.clients
      for each row execute function public.prevent_trial_tin_farming();
  end if;
end $$;

-- 12. DB Trigger: Tiered Team Subuser Seat Cap (account_team_links + account_membership)
create or replace function public.count_owner_active_team_seats(
  p_owner uuid,
  p_exclude_user uuid default null
)
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uids uuid[] := array[]::uuid[];
  v_part uuid[];
  v_count int := 0;
begin
  if p_owner is null then
    return 0;
  end if;

  if to_regclass('public.account_team_links') is not null then
    select coalesce(array_agg(distinct l.member_user_id), array[]::uuid[])
      into v_part
    from public.account_team_links l
    where l.owner_user_id = p_owner
      and l.status = 'active'
      and l.member_user_id is not null
      and l.member_user_id is distinct from p_exclude_user;
    v_uids := v_uids || coalesce(v_part, array[]::uuid[]);
  end if;

  if to_regclass('public.account_membership') is not null
     and to_regclass('public.business_accounts') is not null then
    select coalesce(array_agg(distinct am.user_id), array[]::uuid[])
      into v_part
    from public.account_membership am
    join public.business_accounts ba on ba.id = am.account_id
    where ba.owner_id = p_owner
      and am.is_active = true
      and am.user_id is not null
      and am.user_id is distinct from p_owner
      and am.user_id is distinct from p_exclude_user;
    v_uids := v_uids || coalesce(v_part, array[]::uuid[]);
  end if;

  select count(distinct u) into v_count from unnest(v_uids) as u;
  return coalesce(v_count, 0);
end;
$$;
revoke all on function public.count_owner_active_team_seats(uuid, uuid) from public;
grant execute on function public.count_owner_active_team_seats(uuid, uuid) to authenticated;

create or replace function public.enforce_team_seat_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := new.owner_user_id;
  v_limit int;
  v_active_seats int;
begin
  if v_owner is null or lower(coalesce(new.status, '')) <> 'active' then
    return new;
  end if;

  if tg_op = 'UPDATE' and lower(coalesce(old.status, '')) = 'active' then
    return new;
  end if;

  v_limit := public.get_owner_team_seat_limit(v_owner);
  if v_limit is null then
    return new; -- unlimited (developer/admin)
  end if;

  v_active_seats := public.count_owner_active_team_seats(v_owner, new.member_user_id);

  if v_active_seats >= v_limit then
    raise exception 'Team seat limit reached (% of % active staff seats included on your current plan). Upgrade your plan in Plan & Billing to add more team members.',
      v_active_seats, v_limit
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

create or replace function public.enforce_managed_staff_seat_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_limit int;
  v_active_seats int;
begin
  if not coalesce(new.is_active, false) then
    return new;
  end if;

  if tg_op = 'UPDATE' and coalesce(old.is_active, false) then
    return new;
  end if;

  if to_regclass('public.business_accounts') is null then
    return new;
  end if;

  select ba.owner_id into v_owner
  from public.business_accounts ba
  where ba.id = new.account_id;

  if v_owner is null or new.user_id is not distinct from v_owner then
    return new;
  end if;

  v_limit := public.get_owner_team_seat_limit(v_owner);
  if v_limit is null then
    return new;
  end if;

  v_active_seats := public.count_owner_active_team_seats(v_owner, new.user_id);

  if v_active_seats >= v_limit then
    raise exception 'Team seat limit reached (% of % active staff seats included on your current plan). Upgrade your plan in Plan & Billing to add more team members.',
      v_active_seats, v_limit
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

do $$
begin
  if to_regclass('public.account_team_links') is not null then
    drop trigger if exists trg_enforce_team_seat_limit on public.account_team_links;
    create trigger trg_enforce_team_seat_limit
      before insert or update of status on public.account_team_links
      for each row execute function public.enforce_team_seat_limit();
  end if;

  if to_regclass('public.account_membership') is not null
     and to_regclass('public.business_accounts') is not null then
    drop trigger if exists trg_enforce_managed_staff_seat_limit on public.account_membership;
    create trigger trg_enforce_managed_staff_seat_limit
      before insert or update of is_active on public.account_membership
      for each row execute function public.enforce_managed_staff_seat_limit();
  end if;
end $$;

-- 13. DB Trigger: Server-Side Accounting Period Lock Enforcement -------------
create or replace function public.enforce_accounting_period_lock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb;
  v_old_row jsonb;
  v_client_id text;
  v_tx_date date;
  v_old_date date;
  v_lock_date date;
begin
  if coalesce(current_setting('app.account_deletion', true), '') = 'true' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if to_regclass('public.accounting_period_locks') is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  v_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_client_id := v_row ->> 'client_id';
  v_tx_date := coalesce(
    nullif(v_row ->> 'date', '')::date,
    nullif(v_row ->> 'entry_date', '')::date
  );

  if v_client_id is null or v_tx_date is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  select lock_date into v_lock_date
  from public.accounting_period_locks
  where client_id = v_client_id;

  if v_lock_date is not null and v_tx_date <= v_lock_date then
    raise exception 'Accounting period is locked through % for this workspace. Post a reversing or adjusting entry in an open period instead.',
      v_lock_date
      using errcode = 'P0001';
  end if;

  -- Also block moving an existing locked-period record into an open period
  if tg_op = 'UPDATE' and v_lock_date is not null then
    v_old_row := to_jsonb(old);
    v_old_date := coalesce(
      nullif(v_old_row ->> 'date', '')::date,
      nullif(v_old_row ->> 'entry_date', '')::date
    );
    if v_old_date is not null and v_old_date <= v_lock_date then
      raise exception 'Cannot modify an entry dated % inside a locked accounting period (locked through %).',
        v_old_date, v_lock_date
        using errcode = 'P0001';
    end if;
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

do $$
declare
  v_tbl text;
begin
  if to_regclass('public.accounting_period_locks') is not null then
    foreach v_tbl in array array[
      'sales', 'purchases', 'journal_entries', 'journal_vouchers', 'billing_invoices',
      'debit_credit_memos', 'check_vouchers', 'miscellaneous_payments',
      'inventory_movements'
    ] loop
      if to_regclass('public.' || v_tbl) is not null then
        execute format('drop trigger if exists trg_enforce_accounting_period_lock on public.%I', v_tbl);
        execute format(
          'create trigger trg_enforce_accounting_period_lock before insert or update or delete on public.%I for each row execute function public.enforce_accounting_period_lock()',
          v_tbl
        );
      end if;
    end loop;
  end if;
end $$;

-- 14. Payment Request Integrity: prevent status spoofing & duplicate receipt/GCash reuse --
do $$
begin
  if to_regclass('public.payment_requests') is not null then
    alter table public.payment_requests add column if not exists gcash_reference_no text;
    alter table public.payment_requests add column if not exists receipt_hash text;

    create unique index if not exists uq_payment_requests_receipt_active
      on public.payment_requests (receipt_url)
      where receipt_url is not null and status <> 'rejected';

    create unique index if not exists uq_payment_requests_gcash_ref_active
      on public.payment_requests (upper(trim(gcash_reference_no)))
      where nullif(trim(gcash_reference_no), '') is not null and status <> 'rejected';

    create unique index if not exists uq_payment_requests_receipt_hash_active
      on public.payment_requests (lower(trim(receipt_hash)))
      where nullif(trim(receipt_hash), '') is not null and status <> 'rejected';
  end if;
end $$;

create or replace function public.sanitize_payment_request_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or public.is_developer_or_admin(v_uid) then
    return new;
  end if;

  if new.user_id is distinct from v_uid then
    raise exception 'Cannot submit a payment request for another user.'
      using errcode = '42501';
  end if;

  -- Force server-controlled review fields so clients cannot spoof status='approved'
  new.status := 'pending';
  new.reviewed_by := null;
  new.reviewed_at := null;
  new.admin_notes := null;
  new.gcash_reference_no := nullif(upper(regexp_replace(coalesce(new.gcash_reference_no, ''), '\s+', '', 'g')), '');
  new.receipt_hash := nullif(lower(trim(coalesce(new.receipt_hash, ''))), '');

  return new;
end;
$$;

do $$
begin
  if to_regclass('public.payment_requests') is not null then
    drop trigger if exists trg_sanitize_payment_request_insert on public.payment_requests;
    create trigger trg_sanitize_payment_request_insert
      before insert on public.payment_requests
      for each row execute function public.sanitize_payment_request_insert();
  end if;
end $$;

-- 15. Server-side storage.objects actual byte-size enforcement (blocks size=0 spoofing) --
create or replace function public.enforce_storage_object_quota()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_limit_gb int;
  v_used_bytes bigint;
  v_obj_bytes bigint;
begin
  if v_uid is null or public.is_developer_or_admin(v_uid) then
    return new;
  end if;

  -- Only enforce quota on user document/receipt buckets (allow payment proof uploads to 'receipts')
  if coalesce(new.bucket_id, '') = 'receipts' then
    return new;
  end if;

  v_owner := public.entitlement_owner(v_uid);
  v_limit_gb := public.get_owner_storage_limit_gb(v_owner);
  if v_limit_gb is null then
    return new;
  end if;

  if v_limit_gb <= 0 then
    raise exception 'Cloud file & receipt storage requires an active trial or paid plan. Upgrade in Plan & Billing.'
      using errcode = 'P0001';
  end if;

  v_obj_bytes := greatest(0, coalesce((new.metadata->>'size')::bigint, 0));
  -- On UPDATE (upsert overwrite), only count the net size increase
  if tg_op = 'UPDATE' then
    v_obj_bytes := greatest(0, v_obj_bytes - greatest(0, coalesce((old.metadata->>'size')::bigint, 0)));
    if v_obj_bytes = 0 then
      return new;
    end if;
  end if;

  -- Sum pooled storage across the account owner AND all active team members linked to v_owner
  select coalesce(sum(greatest(0, coalesce((o.metadata->>'size')::bigint, 0))), 0)
    into v_used_bytes
  from storage.objects o
  where coalesce(o.bucket_id, '') <> 'receipts'
    and (
      o.owner = v_owner
      or o.owner in (
        select atl.member_user_id
        from public.account_team_links atl
        where atl.owner_user_id = v_owner
          and lower(coalesce(atl.status, '')) = 'active'
      )
      or o.owner in (
        select am.member_user_id
        from public.account_membership am
        where am.owner_user_id = v_owner
          and coalesce(am.is_active, true) = true
      )
    );

  if (v_used_bytes + v_obj_bytes) > (v_limit_gb::bigint * 1024 * 1024 * 1024) then
    raise exception 'Cloud storage quota exceeded (% GB included). Upgrade your plan or add a +10 GB High-Volume Storage Pack in Plan & Billing.',
      v_limit_gb
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

do $$
begin
  if to_regclass('storage.objects') is not null then
    begin
      drop trigger if exists trg_enforce_storage_object_quota on storage.objects;
      create trigger trg_enforce_storage_object_quota
        before insert or update on storage.objects
        for each row execute function public.enforce_storage_object_quota();
    exception when insufficient_privilege then
      -- On hosted Supabase projects where storage.objects is owned by supabase_storage_admin,
      -- app_files + sales/purchases triggers remain active as fallback.
      null;
    end;
  end if;
end $$;

-- 16. Align payroll_records RLS so paid Team & Payroll staff (edit_transactions) can run payroll --
--     Matches src/lib/pagePermissions.ts ('/payroll' -> edit_transactions, '/payroll/settings' -> manage_settings).
--     Module gating ('team') is enforced by trg_enforce_workspace_and_free_tier on payroll_records.
do $$
begin
  if to_regclass('public.payroll_records') is not null then
    drop policy if exists payroll_records_select_authorized on public.payroll_records;
    create policy payroll_records_select_authorized
      on public.payroll_records
      for select to authenticated
      using (
        public.can_access_client_operation(client_id, 'edit_transactions')
        or public.can_access_client_operation(client_id, 'manage_settings')
      );

    drop policy if exists payroll_records_insert_authorized on public.payroll_records;
    create policy payroll_records_insert_authorized
      on public.payroll_records
      for insert to authenticated
      with check (
        case
          when record_type = 'settings' then public.can_access_client_operation(client_id, 'manage_settings')
          else public.can_access_client_operation(client_id, 'edit_transactions')
        end
      );

    drop policy if exists payroll_records_update_authorized on public.payroll_records;
    create policy payroll_records_update_authorized
      on public.payroll_records
      for update to authenticated
      using (
        case
          when record_type = 'settings' then public.can_access_client_operation(client_id, 'manage_settings')
          else public.can_access_client_operation(client_id, 'edit_transactions')
        end
      )
      with check (
        case
          when record_type = 'settings' then public.can_access_client_operation(client_id, 'manage_settings')
          else public.can_access_client_operation(client_id, 'edit_transactions')
        end
      );

    drop policy if exists payroll_records_delete_authorized on public.payroll_records;
    create policy payroll_records_delete_authorized
      on public.payroll_records
      for delete to authenticated
      using (
        case
          when record_type = 'settings' then public.can_access_client_operation(client_id, 'manage_settings')
          else public.can_access_client_operation(client_id, 'edit_transactions')
        end
      );
  end if;
end $$;
