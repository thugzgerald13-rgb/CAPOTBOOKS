-- =============================================================================
-- table_pagination.sql — Keyset-paginated table loader for lazy / large views.
--
-- The initial-load RPC (get_initial_client_data) intentionally returns the
-- full client dataset in one call — reports are computed client-side from the
-- full dataset, so paginating that call would only add requests, not save
-- bandwidth. This function is for ON-DEMAND loading of large/old slices
-- (e.g. a user opens History for an old month, or a Sales list that grows
-- beyond the initial load). It uses keyset pagination on updated_at + id (no
-- OFFSET, so it stays fast at millions of rows) and is cached client-side via
-- src/lib/paginatedLoad.ts + the existing queryCache in localDb.
--
-- SECURITY: SECURITY INVOKER (RLS applies). Table name is whitelisted to
-- prevent SQL injection via the dynamic query. Safe to re-run.
-- =============================================================================

create or replace function public.get_table_page(
  p_table          text,
  p_client_id      text,
  p_cursor         text default null,   -- JSON {updated_at,id}; null = newest page
  p_limit          int  default 500
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_allowed     boolean;
  v_sql         text;
  v_rows        jsonb;
  v_last_row    jsonb;
  v_next_cursor text;
  v_has_more    boolean;
begin
  if p_client_id is null then return null; end if;
  if p_limit is null or p_limit < 1 or p_limit > 5000 then p_limit := 500; end if;

  -- Whitelist: only tables the app actually uses. Anything else is an error.
  select p_table in (
    'purchases','sales','coa_columns','coa_accounts','journal_columns',
    'journal_entries','journal_vouchers','journal_voucher_lines',
    'inventory_columns','inventory_items','inventory_movements',
    'app_folders','app_files','tin_entries','tax_deadlines','bank_accounts',
    'asset_lapsing_schedule','billing_invoices','financial_report_snapshots'
  ) into v_allowed;
  if not v_allowed then
    raise exception 'get_table_page: table % is not whitelisted', p_table
      using errcode = 'check_violation';
  end if;

  -- Use both updated_at and id as a stable cursor. Timestamp-only cursors can
  -- repeat or skip rows when a page boundary contains tied timestamps.
  v_sql := format(
    $ex$
      select coalesce(
        jsonb_agg(row order by (row ->> 'updated_at')::timestamptz desc, row ->> 'id' desc),
        '[]'::jsonb
      )
      from (
        select to_jsonb(t) as row
        from public.%I t
        where t.client_id = $1
          and (
            $2::jsonb is null
            or (t.updated_at, t.id) < (($2::jsonb ->> 'updated_at')::timestamptz, $2::jsonb ->> 'id')
          )
        order by t.updated_at desc, t.id desc
        limit $3
      ) sub
    $ex$,
    p_table
  );
  execute v_sql using p_client_id, p_cursor, p_limit into v_rows;

  -- next_cursor = oldest row's stable tuple (last element, desc order).
  v_last_row := v_rows -> -1;
  if v_last_row is not null then
    v_next_cursor := jsonb_build_object(
      'updated_at', v_last_row ->> 'updated_at',
      'id', v_last_row ->> 'id'
    )::text;
  end if;

  -- has_more: any row strictly older than this page's oldest row.
  if v_next_cursor is null then
    v_has_more := false;
  else
    v_sql := format(
      $ex$ select exists (
        select 1 from public.%I t
        where t.client_id = $1
          and (t.updated_at, t.id) < (($2::jsonb ->> 'updated_at')::timestamptz, $2::jsonb ->> 'id')
      ) $ex$,
      p_table
    );
    execute v_sql using p_client_id, v_next_cursor::jsonb into v_has_more;
  end if;

  return jsonb_build_object(
    'rows',        v_rows,
    'next_cursor', v_next_cursor,
    'has_more',    v_has_more,
    'page_size',   jsonb_array_length(v_rows)
  );
end;
$$;

revoke all on function public.get_table_page(text, text, text, int) from public;
grant execute on function public.get_table_page(text, text, text, int) to authenticated;
