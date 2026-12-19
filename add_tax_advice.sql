-- ============================================================================
--  Tax tracker — the advisor's answers (spec §5.6, Phase 4).
--
--    tax_advice_log   every question asked in "Ask Legit Grinder" and the
--                     answer given, with the order it was about (order_key,
--                     when there is one) and the what-if deal if one was
--                     worked out — so the reasoning stays with the record.
--
--  Answers are kept, not edited: an admin can read, add and delete, not change.
--  Only an admin can read or write any of it.
--  Run once in the Supabase SQL editor, AFTER add_tax_tracker.sql. Safe to re-run.
-- ============================================================================

create table if not exists public.tax_advice_log (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  order_key   text,
  question    text not null check (length(question) between 1 and 4000),
  answer      text not null check (length(answer) <= 60000),
  deal        jsonb,
  year        int
);
create index if not exists tax_advice_log_order on public.tax_advice_log(order_key);
create index if not exists tax_advice_log_created on public.tax_advice_log(created_at desc);

alter table public.tax_advice_log enable row level security;

drop policy if exists "admin reads" on public.tax_advice_log;
create policy "admin reads" on public.tax_advice_log for select
  using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists "admin adds" on public.tax_advice_log;
create policy "admin adds" on public.tax_advice_log for insert
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists "admin deletes" on public.tax_advice_log;
create policy "admin deletes" on public.tax_advice_log for delete
  using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- An answer can be pinned to an order after it was asked (e.g. a what-if saved as an order).
drop policy if exists "admin links" on public.tax_advice_log;
create policy "admin links" on public.tax_advice_log for update
  using      (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
revoke update on public.tax_advice_log from anon, authenticated;
grant  update (order_key) on public.tax_advice_log to authenticated;

-- ------------------------------------------------------------------
-- Ran clean? Want: table = 1, policies = 4, rls_on = true,
-- only_order_key_editable = true. Paste this result back.
-- ------------------------------------------------------------------
select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'tax_advice_log') as "table",
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'tax_advice_log')                   as policies,
  (select relrowsecurity from pg_class where oid = 'public.tax_advice_log'::regclass)                               as rls_on,
  (not has_column_privilege('authenticated', 'public.tax_advice_log', 'answer', 'UPDATE')
     and has_column_privilege('authenticated', 'public.tax_advice_log', 'order_key', 'UPDATE'))                     as only_order_key_editable;
