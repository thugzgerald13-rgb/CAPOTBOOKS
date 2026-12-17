-- ============================================================================
-- CAPOTBOOKS: Developer Temporary Unlock & Cash/Cheque Payment Unlock
-- Idempotent migration — safe to run multiple times in Supabase SQL Editor.
-- ============================================================================

-- 1. Ensure account_modules & payment_requests constraints accept all current modules, admin grants, and offline payment metadata
alter table public.account_modules drop constraint if exists account_modules_module_check;
alter table public.account_modules
  add constraint account_modules_module_check
  check (module in ('accounting_books','reports','billing','compliance','inventory','team'));

alter table public.account_modules drop constraint if exists account_modules_source_check;
alter table public.account_modules
  add constraint account_modules_source_check
  check (source in ('purchase','admin','legacy_plan'));

alter table public.account_modules add column if not exists billing_cycle text not null default 'monthly';
alter table public.account_modules add column if not exists annual_expires_at timestamptz;
alter table public.account_modules drop constraint if exists account_modules_billing_cycle_check;
alter table public.account_modules
  add constraint account_modules_billing_cycle_check
  check (billing_cycle in ('monthly','annual'));

alter table public.payment_requests drop constraint if exists payment_requests_plan_check;
alter table public.payment_requests add column if not exists modules text[];
alter table public.payment_requests add column if not exists billing_cycle text not null default 'monthly';
alter table public.payment_requests drop constraint if exists payment_requests_billing_cycle_check;
alter table public.payment_requests
  add constraint payment_requests_billing_cycle_check
  check (billing_cycle in ('monthly','annual'));

alter table public.payment_requests
  add column if not exists payment_method text,
  add column if not exists cheque_number text,
  add column if not exists bank_name text,
  add column if not exists reference_no text;

-- 2. Temporary Unlock for Customization (Developer / Admin only)
--    Grants `source = 'admin'` module entitlements for a bounded duration
--    without modifying any genuine `'purchase'` rows.
create or replace function public.developer_grant_temp_unlock(
  p_target_user_id uuid,
  p_modules text[] default null,
  p_duration_hours int default 24,
  p_include_annual boolean default true,
  p_bundle text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_allowed text[] := array['accounting_books','reports','billing','inventory','team','compliance'];
  v_mods text[] := array[]::text[];
  v_mod text;
  v_hours int;
  v_expires_at timestamptz;
  v_plan text := nullif(lower(trim(coalesce(p_bundle, ''))), '');
  v_ws_limit int;
begin
  if not public.is_developer_or_admin(auth.uid()) then
    raise exception 'Admin access required';
  end if;

  if p_target_user_id is null or not exists (select 1 from public.profiles where id = p_target_user_id) then
    raise exception 'Target user profile not found';
  end if;

  v_hours := greatest(1, least(coalesce(p_duration_hours, 24), 2160)); -- 1 hour to 90 days
  v_expires_at := now() + make_interval(hours => v_hours);

  if p_modules is null or coalesce(array_length(p_modules, 1), 0) = 0 then
    v_mods := v_allowed;
  else
    foreach v_mod in array p_modules loop
      if not (v_mod = any (v_allowed)) then
        raise exception 'Unknown module: %', v_mod;
      end if;
      if not (v_mod = any (v_mods)) then
        v_mods := array_append(v_mods, v_mod);
      end if;
    end loop;
  end if;

  perform set_config('capot.allow_billing_update', '1', true);

  foreach v_mod in array v_mods loop
    insert into public.account_modules (
      user_id, module, expires_at, annual_expires_at, source, billing_cycle, updated_at
    )
    values (
      p_target_user_id,
      v_mod,
      v_expires_at,
      case when coalesce(p_include_annual, true) then v_expires_at else null end,
      'admin',
      case when coalesce(p_include_annual, true) then 'annual' else 'monthly' end,
      now()
    )
    on conflict (user_id, module) do update
      set expires_at = greatest(coalesce(account_modules.expires_at, now()), v_expires_at),
          annual_expires_at = case
            when coalesce(p_include_annual, true)
              then greatest(coalesce(account_modules.annual_expires_at, now()), v_expires_at)
            else account_modules.annual_expires_at
          end,
          source = case
            when account_modules.source = 'purchase' and account_modules.expires_at > now() then 'purchase'
            else 'admin'
          end,
          billing_cycle = case
            when coalesce(p_include_annual, true) then 'annual'
            else account_modules.billing_cycle
          end,
          updated_at = now();
  end loop;

  if v_plan in ('essentials','retail','business_pro','practice_starter','practice','practice_pro','firm_unlimited') then
    v_ws_limit := case v_plan
      when 'firm_unlimited'   then null
      when 'practice_pro'     then 30
      when 'practice_starter' then 10
      when 'practice'         then 10
      else 1
    end;
    update public.profiles
       set active_bundle = v_plan,
           workspace_limit = v_ws_limit
     where id = p_target_user_id;
  end if;

  return jsonb_build_object(
    'user_id', p_target_user_id,
    'modules', v_mods,
    'expires_at', v_expires_at,
    'include_annual', coalesce(p_include_annual, true),
    'notes', nullif(trim(coalesce(p_notes, '')), '')
  );
end;
$$;
revoke all on function public.developer_grant_temp_unlock(uuid, text[], int, boolean, text, text) from public;
grant execute on function public.developer_grant_temp_unlock(uuid, text[], int, boolean, text, text) to authenticated;

-- 3. Revoke Temporary Unlock (only removes `source = 'admin'` grants; preserves paid purchases)
create or replace function public.developer_revoke_temp_unlock(
  p_target_user_id uuid,
  p_modules text[] default null
)
returns int
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_deleted int := 0;
begin
  if not public.is_developer_or_admin(auth.uid()) then
    raise exception 'Admin access required';
  end if;

  perform set_config('capot.allow_billing_update', '1', true);

  if p_modules is null or coalesce(array_length(p_modules, 1), 0) = 0 then
    delete from public.account_modules
     where user_id = p_target_user_id
       and source = 'admin';
  else
    delete from public.account_modules
     where user_id = p_target_user_id
       and source = 'admin'
       and module = any (p_modules);
  end if;

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;
revoke all on function public.developer_revoke_temp_unlock(uuid, text[]) from public;
grant execute on function public.developer_revoke_temp_unlock(uuid, text[]) to authenticated;

-- 4. List Active Temporary Unlocks for Developer Dashboard
create or replace function public.developer_list_temp_unlocks()
returns table (
  user_id uuid,
  email text,
  display_name text,
  module text,
  expires_at timestamptz,
  annual_expires_at timestamptz,
  billing_cycle text
)
language sql
security definer
set search_path = public, auth
as $$
  select
    am.user_id,
    u.email::text,
    p.display_name::text,
    am.module::text,
    am.expires_at,
    am.annual_expires_at,
    am.billing_cycle::text
  from public.account_modules am
  join public.profiles p on p.id = am.user_id
  left join auth.users u on u.id = am.user_id
  where public.is_developer_or_admin(auth.uid())
    and am.source = 'admin'
    and am.expires_at > now()
  order by am.expires_at desc, am.module asc;
$$;
revoke all on function public.developer_list_temp_unlocks() from public;
grant execute on function public.developer_list_temp_unlocks() to authenticated;

-- 5. Record Cash / Cheque Payment & Immediately Unlock User
create or replace function public.developer_record_offline_payment_and_unlock(
  p_target_user_id uuid,
  p_payment_method text,
  p_plan text,
  p_modules text[] default null,
  p_billing_cycle text default 'monthly',
  p_amount numeric default 0,
  p_reference_no text default null,
  p_cheque_number text default null,
  p_bank_name text default null,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_method text := lower(trim(coalesce(p_payment_method, '')));
  v_plan text := lower(trim(coalesce(p_plan, '')));
  v_cycle text := case when lower(trim(coalesce(p_billing_cycle, 'monthly'))) = 'annual' then 'annual' else 'monthly' end;
  v_interval interval;
  v_allowed text[] := array['accounting_books','reports','billing','inventory','team','compliance'];
  v_bundle_mods text[];
  v_final_mods text[] := array[]::text[];
  v_mod text;
  v_ws_limit int;
  v_user_email text;
  v_user_name text;
  v_user_role text;
  v_req_id uuid;
  v_note text;
  v_old_gb int;
  v_old_exp timestamptz;
  v_rem_sec numeric;
  v_add_sec numeric;
  v_new_gb int;
begin
  if not public.is_developer_or_admin(auth.uid()) then
    raise exception 'Admin access required';
  end if;

  if v_method not in ('cash', 'cheque') then
    raise exception 'Payment method must be cash or cheque';
  end if;

  if v_method = 'cheque' and nullif(trim(coalesce(p_cheque_number, '')), '') is null then
    raise exception 'Cheque number is required for cheque payments';
  end if;

  select u.email, p.display_name, lower(coalesce(p.user_role, ''))
    into v_user_email, v_user_name, v_user_role
  from public.profiles p
  left join auth.users u on u.id = p.id
  where p.id = p_target_user_id;

  if not found then
    raise exception 'Target user profile not found';
  end if;

  v_note := case
    when v_method = 'cheque' then
      '[CHEQUE #' || trim(p_cheque_number) ||
      case when nullif(trim(coalesce(p_bank_name, '')), '') is not null then ' | ' || trim(p_bank_name) else '' end || ']'
    else '[CASH]'
  end;
  if nullif(trim(coalesce(p_reference_no, '')), '') is not null then
    v_note := v_note || ' Ref/OR: ' || trim(p_reference_no);
  end if;
  if nullif(trim(coalesce(p_notes, '')), '') is not null then
    v_note := v_note || ' — ' || trim(p_notes);
  end if;

  v_interval := case v_cycle when 'annual' then interval '365 days' else interval '30 days' end;

  if v_plan = 'storage_10gb' then
    v_final_mods := array[]::text[];
  else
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

    foreach v_mod in array v_bundle_mods loop
      if not (v_mod = any (v_final_mods)) then
        v_final_mods := array_append(v_final_mods, v_mod);
      end if;
    end loop;

    if p_modules is not null then
      foreach v_mod in array p_modules loop
        if not (v_mod = any (v_allowed)) then
          raise exception 'Unknown module: %', v_mod;
        end if;
        if not (v_mod = any (v_final_mods)) then
          v_final_mods := array_append(v_final_mods, v_mod);
        end if;
      end loop;
    end if;

    if coalesce(array_length(v_final_mods, 1), 0) = 0 then
      raise exception 'Select at least one module or bundle to unlock';
    end if;

    if ('reports' = any (v_final_mods) or 'compliance' = any (v_final_mods))
       and not ('accounting_books' = any (v_final_mods)) then
      v_final_mods := array_append(v_final_mods, 'accounting_books');
    end if;
  end if;

  insert into public.payment_requests (
    user_id, user_email, user_name, plan, modules, billing_cycle, amount,
    status, admin_notes, reviewed_by, reviewed_at,
    payment_method, cheque_number, bank_name, reference_no
  )
  values (
    p_target_user_id,
    v_user_email,
    v_user_name,
    coalesce(nullif(v_plan, ''), 'custom'),
    v_final_mods,
    v_cycle,
    greatest(0, coalesce(p_amount, 0)),
    'approved',
    v_note,
    auth.uid(),
    now(),
    v_method,
    nullif(trim(coalesce(p_cheque_number, '')), ''),
    nullif(trim(coalesce(p_bank_name, '')), ''),
    nullif(trim(coalesce(p_reference_no, '')), '')
  )
  returning id into v_req_id;

  perform set_config('capot.allow_billing_update', '1', true);

  if v_plan = 'storage_10gb' then
    select coalesce(extra_storage_gb, 0), extra_storage_expires_at
      into v_old_gb, v_old_exp
    from public.profiles
    where id = p_target_user_id;

    v_add_sec := extract(epoch from v_interval);
    if v_old_exp is null or v_old_exp <= now() or v_old_gb <= 0 then
      update public.profiles
         set extra_storage_gb = 10,
             extra_storage_expires_at = now() + v_interval
       where id = p_target_user_id;
    else
      v_rem_sec := greatest(0, extract(epoch from (v_old_exp - now())));
      v_new_gb := v_old_gb + 10;
      update public.profiles
         set extra_storage_gb = v_new_gb,
             extra_storage_expires_at = now() + make_interval(secs => ((v_rem_sec * v_old_gb + v_add_sec * 10) / v_new_gb)::double precision)
       where id = p_target_user_id;
    end if;
  else
    foreach v_mod in array v_final_mods loop
      insert into public.account_modules (
        user_id, module, expires_at, annual_expires_at, source, billing_cycle, payment_request_id, updated_at
      )
      values (
        p_target_user_id,
        v_mod,
        now() + v_interval,
        case when v_cycle = 'annual' then now() + interval '365 days' else null end,
        'purchase',
        v_cycle,
        v_req_id,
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
     where id = p_target_user_id;
  end if;

  return v_req_id;
end;
$$;
revoke all on function public.developer_record_offline_payment_and_unlock(uuid, text, text, text[], text, numeric, text, text, text, text) from public;
grant execute on function public.developer_record_offline_payment_and_unlock(uuid, text, text, text[], text, numeric, text, text, text, text) to authenticated;
