-- ============================================================================
-- BIR Annual Inventory List & Schedules Compliance (RMC 57-2015 / RMC 8-2023)
-- Stores per-client, per-tax-year Annex A, B, B-1, C, and Annex D workbooks.
-- Safe to re-run (idempotent). Uses CAPOTBOOKS built-in public.is_client_owner().
-- ============================================================================

create table if not exists public.client_bir_inventory_compliance (
  id uuid primary key default gen_random_uuid(),
  client_id text not null references public.clients(id) on delete cascade,
  tax_year integer not null,
  payload jsonb not null default '{}'::jsonb,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, tax_year)
);

create index if not exists idx_client_bir_inv_comp_client_year
  on public.client_bir_inventory_compliance(client_id, tax_year);

alter table public.client_bir_inventory_compliance enable row level security;

drop policy if exists "client_bir_inv_comp_select" on public.client_bir_inventory_compliance;
create policy "client_bir_inv_comp_select"
  on public.client_bir_inventory_compliance for select
  to authenticated
  using (public.is_client_owner(client_id));

drop policy if exists "client_bir_inv_comp_insert" on public.client_bir_inventory_compliance;
create policy "client_bir_inv_comp_insert"
  on public.client_bir_inventory_compliance for insert
  to authenticated
  with check (public.is_client_owner(client_id));

drop policy if exists "client_bir_inv_comp_update" on public.client_bir_inventory_compliance;
create policy "client_bir_inv_comp_update"
  on public.client_bir_inventory_compliance for update
  to authenticated
  using (public.is_client_owner(client_id))
  with check (public.is_client_owner(client_id));

drop policy if exists "client_bir_inv_comp_delete" on public.client_bir_inventory_compliance;
create policy "client_bir_inv_comp_delete"
  on public.client_bir_inventory_compliance for delete
  to authenticated
  using (public.is_client_owner(client_id));
