-- ============================================================================
--  Tax tracker — shipments (paperwork change request §2.2).
--
--    tax_shipments        one row per consignment the shipping agent billed
--                         him for: date, agent, sea/air, CBM / kg, amount,
--                         agent invoice ref, receipt ref, agent eTIMS w/ PIN.
--    tax_shipment_links   which orders travelled on it, with each order's CBM
--                         or kg (or a typed shilling amount) for sharing the
--                         bill out. Deleting a shipment deletes its links.
--    tax_documents        + shipment_id, and two new kinds: agent_invoice and
--                         agent_receipt, so the agent's papers can be attached.
--
--  Only an admin can read or write any of it.
--  Run once in the Supabase SQL editor, AFTER add_tax_imports.sql. Safe to re-run.
-- ============================================================================

create table if not exists public.tax_shipments (
  id                      uuid primary key default gen_random_uuid(),
  date                    date not null,
  agent                   text,
  mode                    text not null default 'sea' check (mode in ('sea', 'air')),
  cbm                     numeric check (cbm is null or cbm >= 0),
  weight_kg               numeric check (weight_kg is null or weight_kg >= 0),
  amount_ksh              numeric not null default 0 check (amount_ksh >= 0),
  agent_invoice_ref       text,
  receipt_ref             text,
  agent_etims_with_my_pin boolean not null default false,
  notes                   text,
  created_at              timestamptz not null default now()
);
create index if not exists tax_shipments_date on public.tax_shipments(date);

create table if not exists public.tax_shipment_links (
  id           uuid primary key default gen_random_uuid(),
  shipment_id  uuid not null references public.tax_shipments(id) on delete cascade,
  order_key    text not null,
  cbm          numeric check (cbm is null or cbm >= 0),
  weight_kg    numeric check (weight_kg is null or weight_kg >= 0),
  override_ksh numeric check (override_ksh is null or override_ksh >= 0),
  unique (shipment_id, order_key)
);
create index if not exists tax_shipment_links_order on public.tax_shipment_links(order_key);

alter table public.tax_shipments      enable row level security;
alter table public.tax_shipment_links enable row level security;

drop policy if exists "admin only" on public.tax_shipments;
create policy "admin only" on public.tax_shipments for all
  using      (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists "admin only" on public.tax_shipment_links;
create policy "admin only" on public.tax_shipment_links for all
  using      (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- The agent's invoice and receipt can be attached to a shipment.
alter table public.tax_documents add column if not exists shipment_id uuid references public.tax_shipments(id) on delete cascade;
create index if not exists tax_documents_shipment on public.tax_documents(shipment_id);

alter table public.tax_documents drop constraint if exists tax_documents_kind_check;
alter table public.tax_documents add constraint tax_documents_kind_check check (kind in (
  'client_invoice', 'proforma', 'etims_invoice', 'supplier_receipt', 'card_or_bank_proof',
  'agent_etims_invoice', 'delivery_note', 'credit_note', 'client_payment_proof',
  'agent_invoice', 'agent_receipt'));

-- A document belongs to an order, an expense or now a shipment. The original
-- rule (order or expense) was unnamed, so find it by what it says and replace it.
do $$
declare c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.tax_documents'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%order_key IS NOT NULL%'
              and pg_get_constraintdef(oid) ilike '%expense_id IS NOT NULL%'
              and pg_get_constraintdef(oid) not ilike '%shipment_id%'
  loop
    execute format('alter table public.tax_documents drop constraint %I', c);
  end loop;
end $$;
alter table public.tax_documents drop constraint if exists tax_documents_owner_check;
alter table public.tax_documents add constraint tax_documents_owner_check
  check (order_key is not null or expense_id is not null or shipment_id is not null);

-- ------------------------------------------------------------------
-- Ran clean? Want: tables = 2, policies = 2, doc_shipment_column = 1,
-- agent_kinds = true, owner_rule = 1. Paste this result back.
-- ------------------------------------------------------------------
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name in ('tax_shipments', 'tax_shipment_links')) as tables,
  (select count(*) from pg_policies where schemaname = 'public' and tablename in ('tax_shipments', 'tax_shipment_links')) as policies,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'tax_documents' and column_name = 'shipment_id') as doc_shipment_column,
  (select pg_get_constraintdef(oid) like '%agent_receipt%' from pg_constraint where conname = 'tax_documents_kind_check') as agent_kinds,
  (select count(*) from pg_constraint where conrelid = 'public.tax_documents'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) ilike '%expense_id IS NOT NULL%') as owner_rule;
