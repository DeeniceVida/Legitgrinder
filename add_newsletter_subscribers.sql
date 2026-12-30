-- ============================================================================
--  Newsletter sign-ups: the "Get price drops & import tips" box in the footer.
--
--    newsletter_subscribers   people who ASKED for marketing email, with when
--                             they asked and where. Kept apart from customers'
--                             addresses, which were given to place an order.
--
--  Visitors join through join_newsletter() and can do nothing else: they cannot
--  read the list, and the function answers the same whether or not an address
--  was already on it. Only an admin can see or change the list.
--  Run once in the Supabase SQL editor. Safe to re-run.
-- ============================================================================

create table if not exists public.newsletter_subscribers (
  id              uuid primary key default gen_random_uuid(),
  email           text not null check (length(email) between 6 and 254 and email = lower(btrim(email))),
  source          text not null default 'footer' check (length(source) <= 40),
  subscribed_at   timestamptz not null default now(),
  unsubscribed_at timestamptz
);
create unique index if not exists newsletter_subscribers_email on public.newsletter_subscribers(email);

alter table public.newsletter_subscribers enable row level security;
revoke all on public.newsletter_subscribers from anon;

drop policy if exists "admin manages newsletter" on public.newsletter_subscribers;
create policy "admin manages newsletter" on public.newsletter_subscribers for all
  using      (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

create or replace function public.join_newsletter(p_email text, p_source text default 'footer')
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if length(v_email) not between 6 and 254 or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'Please enter a valid email address.';
  end if;

  -- Joining again after leaving is a fresh request, so it starts a new date.
  insert into public.newsletter_subscribers as s (email, source)
  values (v_email, left(coalesce(nullif(btrim(p_source), ''), 'footer'), 40))
  on conflict (email) do update
    set subscribed_at = now(), unsubscribed_at = null, source = excluded.source
    where s.unsubscribed_at is not null;
end;
$$;

revoke all on function public.join_newsletter(text, text) from public;
grant execute on function public.join_newsletter(text, text) to anon, authenticated;

-- Tell the website's API about the new function straight away.
notify pgrst, 'reload schema';

-- ------------------------------------------------------------------
-- Ran clean? Want: table = 1, policies = 1, rls_on = true,
-- visitors_can_join = true, visitors_can_read = false. Paste this result back.
-- ------------------------------------------------------------------
select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'newsletter_subscribers') as "table",
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'newsletter_subscribers')                   as policies,
  (select relrowsecurity from pg_class where oid = 'public.newsletter_subscribers'::regclass)                               as rls_on,
  has_function_privilege('anon', 'public.join_newsletter(text, text)', 'EXECUTE')                                           as visitors_can_join,
  has_table_privilege('anon', 'public.newsletter_subscribers', 'SELECT')                                                    as visitors_can_read;
