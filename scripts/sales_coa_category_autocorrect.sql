-- ============================================================================
-- CAPOTBOOKS: Auto-Correct Posted Sales Income Categories to Chart of Accounts
-- Run in Supabase -> SQL Editor. 100% Idempotent (safe to re-run).
--
-- Safely updates ONLY `public.sales.income_type` (and matching revenue credit
-- lines in `public.gl_journal_lines` when present) on non-voided sales rows
-- using the controlled `app.allow_posted_update` bypass so BIR Annex B core
-- financial fields (amounts, VAT, dates, TINs, invoice numbers) remain intact.
-- ============================================================================

create or replace function public.auto_correct_sales_coa_categories(
  p_client_id text,
  p_groups jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_is_allowed boolean := false;
  v_grp jsonb;
  v_title text;
  v_acct_id text;
  v_ids text[];
  v_row_count int := 0;
  v_updated_sales int := 0;
  v_updated_gl int := 0;
  v_has_is_voided boolean := false;
  v_has_gl_tables boolean := false;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  -- Authorize client owner or developer/admin
  v_is_allowed := coalesce(public.is_client_owner(p_client_id), false)
    or exists (
      select 1 from public.profiles p
      where p.id = v_uid and lower(coalesce(p.role, '')) in ('admin', 'developer', 'dev')
    )
    or exists (
      select 1 from auth.users u
      where u.id = v_uid and lower(trim(coalesce(u.email, ''))) = 'thugz.gerald13@gmail.com'
    );

  if not v_is_allowed then
    raise exception 'Not authorized to update sales categories for this client';
  end if;

  if p_groups is null or jsonb_typeof(p_groups) <> 'array' then
    return jsonb_build_object('updated_sales', 0, 'updated_gl_lines', 0);
  end if;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'sales' and column_name = 'is_voided'
  ) into v_has_is_voided;

  select (
    to_regclass('public.gl_journal_entries') is not null
    and to_regclass('public.gl_journal_lines') is not null
  ) into v_has_gl_tables;

  -- Controlled BIR Annex B migration bypass (only income_type / revenue COA mapping changes)
  perform set_config('app.allow_posted_update', 'true', true);

  for v_grp in select * from jsonb_array_elements(p_groups)
  loop
    v_title := nullif(trim(coalesce(v_grp->>'income_type', '')), '');
    v_acct_id := nullif(trim(coalesce(v_grp->>'account_id', '')), '');
    select coalesce(array_agg(x), array[]::text[])
      into v_ids
      from jsonb_array_elements_text(coalesce(v_grp->'ids', '[]'::jsonb)) as t(x);

    if v_title is null or coalesce(array_length(v_ids, 1), 0) = 0 then
      continue;
    end if;

    if v_has_is_voided then
      update public.sales
         set income_type = v_title,
             updated_at = now()
       where client_id = p_client_id
         and id = any(v_ids)
         and coalesce(is_voided, false) = false
         and income_type is distinct from v_title;
    else
      update public.sales
         set income_type = v_title,
             updated_at = now()
       where client_id = p_client_id
         and id = any(v_ids)
         and income_type is distinct from v_title;
    end if;

    get diagnostics v_row_count = row_count;
    v_updated_sales := v_updated_sales + v_row_count;

    -- Keep posted DB GL revenue credit lines aligned with the corrected COA account_id
    if v_has_gl_tables and v_acct_id is not null then
      update public.gl_journal_lines l
         set account_id = v_acct_id
        from public.gl_journal_entries e
       where l.entry_id = e.id
         and e.client_id = p_client_id
         and e.source_type = 'sale'
         and e.source_id = any(v_ids)
         and coalesce(l.credit, 0) > 0
         and coalesce(l.debit, 0) = 0
         and l.account_id <> v_acct_id
         and l.account_id not in ('212000', '211000', '213000')
         and lower(coalesce(l.particulars, '')) not like '%output vat%'
         and lower(coalesce(l.particulars, '')) not like '%output tax%';

      get diagnostics v_row_count = row_count;
      v_updated_gl := v_updated_gl + v_row_count;
    end if;
  end loop;

  return jsonb_build_object(
    'updated_sales', v_updated_sales,
    'updated_gl_lines', v_updated_gl
  );
end;
$$;

revoke all on function public.auto_correct_sales_coa_categories(text, jsonb) from public;
grant execute on function public.auto_correct_sales_coa_categories(text, jsonb) to authenticated;
