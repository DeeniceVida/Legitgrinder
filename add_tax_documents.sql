-- ============================================================================
--  Tax tracker — Phase 2: paperwork.
--
--    tax_documents         one row per receipt, eTIMS invoice, credit note…
--                          attached to an order or an expense. A row can also
--                          say "kept on paper / in WhatsApp" with no file.
--    tax-documents bucket  where uploaded files go. PRIVATE: no public link
--                          exists; the admin page asks for a link that expires
--                          after a minute each time a file is opened.
--    tax_orders.customs_under_my_pin
--                          ticked when an import cleared customs under HIS PIN.
--
--  Only an admin can read, upload or delete anything here.
--  Run once in the Supabase SQL editor, AFTER add_tax_tracker.sql. Safe to re-run.
-- ============================================================================

alter table public.tax_orders add column if not exists customs_under_my_pin boolean;

create table if not exists public.tax_documents (
  id          uuid primary key default gen_random_uuid(),
  order_key   text,
  expense_id  uuid references public.tax_expenses(id) on delete cascade,
  kind        text not null check (kind in ('client_invoice', 'proforma', 'etims_invoice', 'supplier_receipt',
                                            'card_or_bank_proof', 'agent_etims_invoice', 'delivery_note', 'credit_note')),
  file_path   text,
  file_name   text,
  note        text,
  uploaded_at timestamptz not null default now(),
  check (order_key is not null or expense_id is not null),
  check (file_path is not null or coalesce(note, '') <> '')
);
create index if not exists tax_documents_order_key on public.tax_documents(order_key);

alter table public.tax_documents enable row level security;
drop policy if exists "admin only" on public.tax_documents;
create policy "admin only" on public.tax_documents for all
  using      (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- The bucket. public = false is the whole point: files are reachable only
-- through a short-lived signed link, and only an admin can get one.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tax-documents', 'tax-documents', false, 10485760,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "tax documents admin only" on storage.objects;
create policy "tax documents admin only" on storage.objects for all to authenticated
  using      (bucket_id = 'tax-documents' and exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (bucket_id = 'tax-documents' and exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- ------------------------------------------------------------------
-- Ran clean? Want: documents_table = 1, customs_column = 1,
-- bucket_private = true, storage_policy = 1. Paste this result back.
-- ------------------------------------------------------------------
select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'tax_documents') as documents_table,
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'tax_orders'
     and column_name = 'customs_under_my_pin') as customs_column,
  (select not public from storage.buckets where id = 'tax-documents') as bucket_private,
  (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and policyname = 'tax documents admin only') as storage_policy;
