-- ============================================================================
--  Tax tracker — Phase 1.
--
--  Three private tables. Nothing here touches invoices: the Tax tab READS your
--  invoices as they are, and these tables only hold what invoices don't —
--
--    tax_settings  the tax bands, relief, TOT rate, exchange rates. One row.
--    tax_orders    either extra details for one invoice (its eTIMS number, a
--                  corrected type, "cancelled", "personal — leave out"), or a
--                  whole order of its own, e.g. a shipping-only job.
--    tax_expenses  money out: rent, airtime, packaging, owner's pay…
--
--  Only an admin can read or write any of it. No one else, not even a signed-in
--  customer, can see a row.
--
--  Run once in the Supabase SQL editor. Safe to re-run.
-- ============================================================================

create table if not exists public.tax_settings (
  id         int primary key default 1 check (id = 1),
  settings   jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into public.tax_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.tax_orders (
  id                       uuid primary key default gen_random_uuid(),
  invoice_id               uuid unique references public.invoices(id) on delete cascade,
  date                     date,
  client_name              text,
  client_kra_pin           text,
  type                     text check (type in ('AGENT', 'STOCK', 'SHIPPING_ONLY')),
  description              text,
  status                   text check (status in ('quoted', 'deposit_paid', 'ordered', 'in_transit', 'delivered', 'paid_in_full', 'cancelled')),
  item_cost_ksh            numeric,
  passthrough_shipping_ksh numeric,
  service_fee_ksh          numeric,
  personal_fee_ksh         numeric,
  sale_price_ksh           numeric,
  qty                      numeric,
  unit_landed_cost_ksh     numeric,
  client_charge_ksh        numeric,
  agent_charge_ksh         numeric,
  etims_invoice_no         text,
  etims_amount_ksh         numeric,
  etims_issued_at          date,
  excluded                 boolean,
  notes                    text,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

create table if not exists public.tax_expenses (
  id                            uuid primary key default gen_random_uuid(),
  date                          date not null,
  amount_ksh                    numeric not null check (amount_ksh >= 0),
  channel                       text not null default 'bank_kes'
                                check (channel in ('till', 'bank_kes', 'bank_usd', 'card', 'mpesa_personal', 'cash')),
  category                      text not null default 'other'
                                check (category in ('goods_import', 'freight_clearance', 'agent_fee', 'local_delivery', 'packaging',
                                                    'shop_rent', 'transport', 'internet_airtime', 'bank_mpesa_charges', 'marketing', 'other')),
  description                   text,
  order_key                     text,
  has_etims_with_my_pin         boolean not null default false,
  is_import_with_customs_record boolean not null default false,
  tag                           text not null default 'business' check (tag in ('business', 'personal', 'owner_pay')),
  created_at                    timestamptz not null default now()
);

alter table public.tax_settings enable row level security;
alter table public.tax_orders   enable row level security;
alter table public.tax_expenses enable row level security;

drop policy if exists "admin only" on public.tax_settings;
create policy "admin only" on public.tax_settings for all
  using      (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists "admin only" on public.tax_orders;
create policy "admin only" on public.tax_orders for all
  using      (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists "admin only" on public.tax_expenses;
create policy "admin only" on public.tax_expenses for all
  using      (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- ------------------------------------------------------------------
-- Ran clean? Want: tables = 3, policies = 3, settings_row = 1.
-- Paste this result back.
-- ------------------------------------------------------------------
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name in ('tax_settings', 'tax_orders', 'tax_expenses')) as tables,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename in ('tax_settings', 'tax_orders', 'tax_expenses')) as policies,
  (select count(*) from public.tax_settings) as settings_row;
