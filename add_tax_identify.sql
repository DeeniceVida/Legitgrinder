-- ============================================================================
--  Tax tracker — "To identify" (paperwork change request §4).
--
--    tax_orders  + identify_status   what he decided about a sale that didn't
--                                    say who bought or what was bought:
--                                    described (now it does), linked (same
--                                    sale as another order), personal (not
--                                    business) or refund (money given back).
--                + linked_order_key  the order it is the same sale as.
--
--  The table is already admin-only; nothing else changes.
--  Run once in the Supabase SQL editor, AFTER add_tax_imports.sql. Safe to re-run.
-- ============================================================================

alter table public.tax_orders add column if not exists identify_status text;
alter table public.tax_orders add column if not exists linked_order_key text;

alter table public.tax_orders drop constraint if exists tax_orders_identify_status_check;
alter table public.tax_orders add constraint tax_orders_identify_status_check
  check (identify_status is null or identify_status in ('described', 'linked', 'personal', 'refund'));

-- ------------------------------------------------------------------
-- Ran clean? Want: new_columns = 2, status_rule = 1, still_admin_only = true.
-- Paste this result back.
-- ------------------------------------------------------------------
select
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'tax_orders'
     and column_name in ('identify_status', 'linked_order_key')) as new_columns,
  (select count(*) from pg_constraint where conname = 'tax_orders_identify_status_check') as status_rule,
  (select relrowsecurity from pg_class where oid = 'public.tax_orders'::regclass) as still_admin_only;
