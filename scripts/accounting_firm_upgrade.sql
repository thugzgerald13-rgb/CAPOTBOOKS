-- ============================================================================
-- scripts/accounting_firm_upgrade.sql
-- Idempotent Supabase / PostgreSQL Migration for CAPOTBOOKS Accounting Firm Suite
-- ============================================================================
-- Safe to run multiple times in Supabase SQL Editor.
-- Adds:
--   1. Partial-payment tracking (`amount_paid`, `payments`) on `billing_invoices`
--   2. `firm_client_engagements` (retainers, EWT ATC, service scopes, preparer/reviewer)
--   3. `firm_tax_workflows` (multi-client BIR & statutory filing workflow matrix)
--   4. `client_period_closes` (8-step CPA month-end close checklist & sign-offs)
--   5. `pbc_requests` (Prepared-By-Client document intake & working paper refs)
-- ============================================================================

begin;

-- 1. Partial payment columns on billing_invoices
alter table if exists public.billing_invoices
  add column if not exists amount_paid numeric(18, 2) not null default 0;

alter table if exists public.billing_invoices
  add column if not exists payments jsonb not null default '[]'::jsonb;

-- Helper RLS check: caller owns the client OR is an active team member granted access
create or replace function public.can_access_firm_client_data(p_client_id text)
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or p_client_id is null then
    return false;
  end if;

  if exists (
    select 1 from public.clients c
    where c.id = p_client_id and c.user_id = v_uid
  ) then
    return true;
  end if;

  -- Check team client permissions if table exists
  if to_regclass('public.account_team_client_permissions') is not null then
    if exists (
      select 1
      from public.account_team_client_permissions p
      join public.account_team_links l
        on l.owner_user_id = p.owner_user_id
       and l.member_user_id = p.member_user_id
      where p.member_user_id = v_uid
        and p.client_id = p_client_id
        and l.status = 'active'
    ) then
      return true;
    end if;
  end if;

  return false;
end;
$$;

-- 2. Firm Client Engagements & Retainer Contracts
create table if not exists public.firm_client_engagements (
  client_id text primary key references public.clients(id) on delete cascade,
  engagement_status text not null default 'active',
  retainer_fee numeric(18, 2) not null default 0,
  billing_day integer not null default 5,
  ewt_atc text not null default 'WC010',
  ewt_rate numeric(8, 4) not null default 0.10,
  service_scopes jsonb not null default '["Bookkeeping","Tax Filing"]'::jsonb,
  preparer_name text,
  preparer_email text,
  reviewer_name text,
  reviewer_email text,
  notes text,
  updated_at timestamptz not null default now()
);

alter table public.firm_client_engagements enable row level security;

drop policy if exists "firm_client_engagements_access" on public.firm_client_engagements;
create policy "firm_client_engagements_access"
  on public.firm_client_engagements
  for all
  to authenticated
  using (public.can_access_firm_client_data(client_id))
  with check (public.can_access_firm_client_data(client_id));

-- 3. Multi-Client BIR & Statutory Filing Workflow Matrix
create table if not exists public.firm_tax_workflows (
  id bigint generated always as identity primary key,
  client_id text not null references public.clients(id) on delete cascade,
  period_ym text not null,
  form_code text not null,
  workflow_status text not null default 'not_started',
  due_date text,
  ref_no text,
  date_filed text,
  amount_paid numeric(18, 2),
  prepared_by text,
  reviewed_by text,
  notes text,
  updated_at timestamptz not null default now(),
  unique (client_id, period_ym, form_code)
);

create index if not exists idx_firm_tax_workflows_period
  on public.firm_tax_workflows (period_ym, client_id);

alter table public.firm_tax_workflows enable row level security;

drop policy if exists "firm_tax_workflows_access" on public.firm_tax_workflows;
create policy "firm_tax_workflows_access"
  on public.firm_tax_workflows
  for all
  to authenticated
  using (public.can_access_firm_client_data(client_id))
  with check (public.can_access_firm_client_data(client_id));

-- 4. CPA Month-End Close Checklists & Working Paper Sign-Offs
create table if not exists public.client_period_closes (
  id bigint generated always as identity primary key,
  client_id text not null references public.clients(id) on delete cascade,
  period_ym text not null,
  status text not null default 'open',
  checklist_json jsonb not null default '{}'::jsonb,
  prepared_by text,
  reviewed_by text,
  signed_off_at timestamptz,
  review_notes text,
  updated_at timestamptz not null default now(),
  unique (client_id, period_ym)
);

create index if not exists idx_client_period_closes_period
  on public.client_period_closes (period_ym, client_id);

alter table public.client_period_closes enable row level security;

drop policy if exists "client_period_closes_access" on public.client_period_closes;
create policy "client_period_closes_access"
  on public.client_period_closes
  for all
  to authenticated
  using (public.can_access_firm_client_data(client_id))
  with check (public.can_access_firm_client_data(client_id));

-- 5. Prepared-By-Client (PBC) Document Request & Intake Tracker
create table if not exists public.pbc_requests (
  id text primary key,
  client_id text not null references public.clients(id) on delete cascade,
  period_ym text not null,
  category text not null default 'Corporate / Other',
  title text not null,
  wp_ref text not null default 'WP-00',
  status text not null default 'requested',
  due_date text,
  linked_file_id text,
  linked_file_name text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_pbc_requests_client_period
  on public.pbc_requests (client_id, period_ym);

alter table public.pbc_requests enable row level security;

drop policy if exists "pbc_requests_access" on public.pbc_requests;
create policy "pbc_requests_access"
  on public.pbc_requests
  for all
  to authenticated
  using (public.can_access_firm_client_data(client_id))
  with check (public.can_access_firm_client_data(client_id));

commit;

-- ============================================================================
-- PHASE 2 ADDITIONS: Cloud Bank Reconciliation & Shared PFRS Statement Templates
-- ============================================================================

begin;

-- 6. Cloud-Synced Bank Reconciliation Cleared Items & Auto-Match Rules
create table if not exists public.bank_reconciliation_states (
  client_id text not null references public.clients(id) on delete cascade,
  account_id text not null,
  cleared_ids jsonb not null default '{}'::jsonb,
  rules_json jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (client_id, account_id)
);

alter table public.bank_reconciliation_states enable row level security;

drop policy if exists "bank_reconciliation_states_access" on public.bank_reconciliation_states;
create policy "bank_reconciliation_states_access"
  on public.bank_reconciliation_states
  for all
  to authenticated
  using (public.can_access_firm_client_data(client_id))
  with check (public.can_access_firm_client_data(client_id));

-- 7. Cloud-Synced Bank Reconciliation Completed Snapshots / History
create table if not exists public.bank_reconciliation_history (
  id text primary key,
  client_id text not null references public.clients(id) on delete cascade,
  account_id text not null,
  account_name text not null default '',
  statement_end_date text not null,
  statement_ending_balance numeric(18, 2) not null default 0,
  cleared_book_balance numeric(18, 2) not null default 0,
  cleared_count integer not null default 0,
  uncleared_count integer not null default 0,
  difference numeric(18, 2) not null default 0,
  reconciled_at text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_bank_reconciliation_history_client
  on public.bank_reconciliation_history (client_id, statement_end_date desc);

alter table public.bank_reconciliation_history enable row level security;

drop policy if exists "bank_reconciliation_history_access" on public.bank_reconciliation_history;
create policy "bank_reconciliation_history_access"
  on public.bank_reconciliation_history
  for all
  to authenticated
  using (public.can_access_firm_client_data(client_id))
  with check (public.can_access_firm_client_data(client_id));

-- 8. Cloud-Synced Memorized PFRS Statement Writer Templates (per Firm / Account Owner)
create table if not exists public.firm_statement_templates (
  user_id uuid primary key references auth.users(id) on delete cascade,
  templates_json jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.firm_statement_templates enable row level security;

drop policy if exists "firm_statement_templates_own" on public.firm_statement_templates;
create policy "firm_statement_templates_own"
  on public.firm_statement_templates
  for all
  to authenticated
  using (
    user_id = auth.uid()
    or (
      to_regclass('public.account_team_links') is not null
      and exists (
        select 1 from public.account_team_links l
        where l.owner_user_id = firm_statement_templates.user_id
          and l.member_user_id = auth.uid()
          and l.status = 'active'
      )
    )
  )
  with check (
    user_id = auth.uid()
    or (
      to_regclass('public.account_team_links') is not null
      and exists (
        select 1 from public.account_team_links l
        where l.owner_user_id = firm_statement_templates.user_id
          and l.member_user_id = auth.uid()
          and l.status = 'active'
      )
    )
  );

commit;
