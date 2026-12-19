-- ============================================================================
--  Tax tracker — Phase 3: imports.
--
--    tax_imports    one row per file imported (invoice sheet or statement).
--                   Undoing an import deletes everything that came from it.
--    tax_payments   every M-Pesa / Till / bank line, tagged business,
--                   client money, personal, owner's pay or refund. The same
--                   line imported twice lands once (channel + fingerprint).
--    tax_orders     + import_id, received_ksh, import_fingerprint — orders
--                   from his invoice sheet, never imported twice; + payment_ref,
--                   the M-Pesa / bank code proving the client paid.
--    tax_expenses   + source_payment_id — a statement line tagged "business
--                   cost" becomes an expense, and goes with it if untagged.
--    bucket         the original files are kept in the private
--                   tax-documents bucket, so it now also takes CSV / Excel.
--    tax_documents  + a new kind, client_payment_proof (an M-Pesa message or
--                   bank slip showing the client paid).
--
--  Only an admin can read or write any of it.
--  Run once in the Supabase SQL editor, AFTER add_tax_documents.sql. Safe to re-run.
-- ============================================================================

create table if not exists public.tax_imports (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('invoice_sheet', 'statement')),
  channel     text,
  file_name   text,
  file_path   text,
  row_count   int not null default 0,
  imported_at timestamptz not null default now()
);

create table if not exists public.tax_payments (
  id              uuid primary key default gen_random_uuid(),
  import_id       uuid references public.tax_imports(id) on delete cascade,
  date            date not null,
  amount_ksh      numeric not null check (amount_ksh >= 0),
  direction       text not null check (direction in ('in', 'out')),
  channel         text not null check (channel in ('till', 'bank_kes', 'bank_usd', 'card', 'mpesa_personal', 'cash')),
  description     text,
  reference       text,
  tag             text check (tag in ('business_income', 'business_expense', 'client_disbursement', 'personal', 'owner_pay', 'refund')),
  order_key       text,
  match_method    text check (match_method in ('reference', 'amount', 'manual')),
  original_amount numeric,
  currency        text,
  fingerprint     text not null,
  created_at      timestamptz not null default now(),
  unique (channel, fingerprint)
);
create index if not exists tax_payments_date on public.tax_payments(date);

alter table public.tax_orders add column if not exists import_id uuid references public.tax_imports(id) on delete cascade;
alter table public.tax_orders add column if not exists received_ksh numeric;
alter table public.tax_orders add column if not exists import_fingerprint text;
-- The M-Pesa / bank code for the client's payment — proof the client paid.
alter table public.tax_orders add column if not exists payment_ref text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'tax_orders_import_fingerprint_key') then
    alter table public.tax_orders add constraint tax_orders_import_fingerprint_key unique (import_fingerprint);
  end if;
end $$;

alter table public.tax_expenses add column if not exists source_payment_id uuid references public.tax_payments(id) on delete cascade;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'tax_expenses_source_payment_id_key') then
    alter table public.tax_expenses add constraint tax_expenses_source_payment_id_key unique (source_payment_id);
  end if;
end $$;

alter table public.tax_imports  enable row level security;
alter table public.tax_payments enable row level security;

drop policy if exists "admin only" on public.tax_imports;
create policy "admin only" on public.tax_imports for all
  using      (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists "admin only" on public.tax_payments;
create policy "admin only" on public.tax_payments for all
  using      (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Proof the client paid can be uploaded as a document of its own.
alter table public.tax_documents drop constraint if exists tax_documents_kind_check;
alter table public.tax_documents add constraint tax_documents_kind_check check (kind in (
  'client_invoice', 'proforma', 'etims_invoice', 'supplier_receipt', 'card_or_bank_proof',
  'agent_etims_invoice', 'delivery_note', 'credit_note', 'client_payment_proof'));

-- Keep the original statement / sheet next to the receipts, still private.
update storage.buckets
   set allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic',
                                  'text/csv', 'text/plain', 'application/vnd.ms-excel',
                                  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
       public = false
 where id = 'tax-documents';

-- ------------------------------------------------------------------
-- Ran clean? Want: tables = 2, new_columns = 5, policies = 2,
-- bucket_takes_csv = true, payment_proof_kind = true. Paste this result back.
-- ------------------------------------------------------------------
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name in ('tax_imports', 'tax_payments')) as tables,
  (select count(*) from information_schema.columns where table_schema = 'public' and (
      (table_name = 'tax_orders' and column_name in ('import_id', 'received_ksh', 'import_fingerprint', 'payment_ref'))
   or (table_name = 'tax_expenses' and column_name = 'source_payment_id'))) as new_columns,
  (select count(*) from pg_policies where schemaname = 'public' and tablename in ('tax_imports', 'tax_payments')) as policies,
  (select 'text/csv' = any(allowed_mime_types) and not public from storage.buckets where id = 'tax-documents') as bucket_takes_csv,
  (select pg_get_constraintdef(oid) like '%client_payment_proof%' from pg_constraint where conname = 'tax_documents_kind_check') as payment_proof_kind;
