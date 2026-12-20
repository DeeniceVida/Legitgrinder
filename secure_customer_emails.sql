-- Customer emails are built from YOUR records, not from what a web page says.
-- Run ONCE in Supabase Dashboard → SQL Editor. Safe to run again.
-- Covers: payment receipts (parts 1–2) and the "delivery booked" email (part 3).
--
-- Why: /api/send-email used to email whatever name, amounts, pay details and
-- PDF the caller sent, to whatever address it named. Anyone who found the URL
-- could send a genuine-looking LegitGrinder invoice with their own payment
-- details to your customers.
--
-- Now a public page (pay link, shop checkout, group-buy deposit) sends only
-- "receipt for order X, payment reference Y". The server calls the function
-- below, which hands back the STORED email, name and amounts — and only when
-- that reference really is on that order. Each payment reference gets ONE
-- receipt; asking again is refused. Your dashboard keeps sending freely, but
-- only while you are signed in as admin.

-- ── 1. One row per receipt already emailed (so a reference is used once) ────
create table if not exists public.receipt_email_claims (
  reference   text primary key,               -- lower-cased payment reference
  source      text not null check (source in ('invoice', 'group')),
  record_no   text not null,                  -- invoice number or group order code
  sent_to     text,
  claimed_at  timestamptz not null default now()
);

alter table public.receipt_email_claims enable row level security;

-- You can see the list from the dashboard; nobody else can read or write it.
drop policy if exists "admin reads" on public.receipt_email_claims;
create policy "admin reads" on public.receipt_email_claims for select
  using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));


-- ── 2. The only door a public page has: claim the receipt for one payment ───
create or replace function public.claim_receipt_email(
  p_source    text,
  p_number    text,
  p_reference text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ref   text := lower(btrim(coalesce(p_reference, '')));
  v_no    text := lower(btrim(coalesce(p_number, '')));
  v       jsonb;
  v_email text;
  v_rows  int;
begin
  -- Paystack references are long random strings; anything this short is a guess.
  if length(v_ref) < 6 or v_no = '' then
    return jsonb_build_object('ok', false, 'error', 'missing');
  end if;

  if p_source = 'invoice' then
    select jsonb_build_object(
             'number',        i.invoice_number,
             'clientName',    i.client_name,
             'productName',   i.product_name,
             'quantity',      greatest(coalesce(i.quantity, 1), 1),
             'currency',      coalesce(nullif(i.currency, ''), 'KES'),
             'totalKES',      coalesce(i.total_kes, 0),
             'amountPaidKES', coalesce(i.amount_paid_kes,
                                       case when i.is_paid then coalesce(i.total_kes, 0) else 0 end),
             'email',         i.client_email
           )
      into v
      from public.invoices i
     where lower(i.invoice_number) = v_no
       and lower(btrim(coalesce(i.paystack_reference, ''))) = v_ref
     order by i.created_at desc
     limit 1;

  elsif p_source = 'group' then
    select jsonb_build_object(
             'number',        o.order_code,
             'clientName',    o.client_name,
             'productName',   c.title || coalesce(' · ' || nullif(o.color, ''), ''),
             'quantity',      greatest(coalesce(o.units, 1), 1),
             'currency',      'KES',
             'totalKES',      coalesce(o.total_kes, 0),
             'amountPaidKES', coalesce(o.amount_paid_kes, 0),
             'email',         o.client_email
           )
      into v
      from public.group_orders o
      join public.group_campaigns c on c.id = o.campaign_id
     where lower(o.order_code) = v_no
       and (   lower(btrim(coalesce(o.paystack_reference, ''))) = v_ref
            or lower(btrim(coalesce(o.balance_reference, '')))  = v_ref)
     limit 1;

  else
    return jsonb_build_object('ok', false, 'error', 'bad_source');
  end if;

  if v is null then
    return jsonb_build_object('ok', false, 'error', 'no_match');
  end if;

  v_email := btrim(coalesce(v ->> 'email', ''));
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    return jsonb_build_object('ok', false, 'error', 'no_email');
  end if;

  insert into public.receipt_email_claims (reference, source, record_no, sent_to)
  values (v_ref, p_source, v ->> 'number', v_email)
  on conflict (reference) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('ok', false, 'error', 'already_sent');
  end if;

  return (v - 'email') || jsonb_build_object('ok', true, 'email', v_email);
end;
$$;

revoke all on function public.claim_receipt_email(text, text, text) from public;
grant execute on function public.claim_receipt_email(text, text, text) to anon, authenticated;


-- ── 3. "Your delivery is booked" — once, to the address given at booking ────
-- The booking page used to tell /api/delivery-booked who to email and what
-- link to put in it. Now it sends only the booking's own tracking token; this
-- hands back what was STORED when the delivery was booked, once per booking,
-- and only in the first two hours (the email goes out the moment they book).
alter table public.deliveries add column if not exists booked_email_sent_at timestamptz;

create or replace function public.claim_delivery_booked_email(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  if p_token is null or length(p_token) < 12 then
    return jsonb_build_object('ok', false, 'error', 'missing');
  end if;

  update public.deliveries d
     set booked_email_sent_at = now()
   where d.customer_token = p_token
     and d.booked_email_sent_at is null
     and d.created_at > now() - interval '2 hours'
     and d.customer_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  returning jsonb_build_object(
           'ok',                  true,
           'email',               d.customer_email,
           'customerName',        d.customer_name,
           'item',                d.item_description,
           'reference',           d.invoice_number,
           'deliveryType',        d.delivery_type,
           'courierName',         d.courier_name,
           'receiverDestination', d.receiver_destination,
           'dropBuilding',        d.drop_building,
           'dropUnit',            d.drop_unit,
           'feeKES',              d.delivery_fee_kes,
           'customerToken',       d.customer_token)
    into v;

  if v is null then
    -- Say which, without revealing anything about the booking.
    if exists (select 1 from public.deliveries where customer_token = p_token and booked_email_sent_at is not null) then
      return jsonb_build_object('ok', false, 'error', 'already_sent');
    end if;
    return jsonb_build_object('ok', false, 'error', 'no_match');
  end if;
  return v;
end;
$$;

revoke all on function public.claim_delivery_booked_email(text) from public;
grant execute on function public.claim_delivery_booked_email(text) to anon, authenticated;


-- ------------------------------------------------------------------
-- Ran clean? Want: table = 1, rls_on = true, policies = 1,
-- function = 1, refuses_guess = true, delivery_column = 1,
-- delivery_function = 1, delivery_refuses_guess = true. Paste this back.
-- (the refuses_guess checks call each function with a made-up order or
--  token; they must say no_match and save nothing.)
-- ------------------------------------------------------------------
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name = 'receipt_email_claims')                          as "table",
  (select relrowsecurity from pg_class where oid = 'public.receipt_email_claims'::regclass)         as rls_on,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'receipt_email_claims')                              as policies,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'claim_receipt_email')                                as "function",
  (public.claim_receipt_email('invoice', 'NOT-A-REAL-ORDER', 'not-a-real-ref') ->> 'error' = 'no_match') as refuses_guess,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'deliveries' and column_name = 'booked_email_sent_at')   as delivery_column,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'claim_delivery_booked_email')                        as delivery_function,
  (public.claim_delivery_booked_email('not-a-real-token-000') ->> 'error' = 'no_match')             as delivery_refuses_guess;
