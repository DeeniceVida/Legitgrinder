-- ─────────────────────────────────────────────────────────────────────────────
-- Take EVERY chosen option off the shelf, not just the first one.
--
-- A buyer who picks a pegboard AND a container is buying two things. Checkout
-- only ever deducted one of them: `decrement_variant_stock` takes a single
-- type/name, so the container stayed on the shelf and the shop kept selling
-- containers it no longer had.
--
-- This takes the whole selection at once, which also means the product's own
-- count comes down ONCE for the sale rather than once per option — calling the
-- old function twice would have taken two boards off for one board sold.
--
-- The old function is left exactly as it is: the site falls back to it when
-- this one is not installed yet, so prices and stock stay right whichever
-- order the deploy and this migration happen in.
--
-- Safe to run twice.
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.decrement_variant_options(
  p_product_id uuid,
  p_options jsonb,   -- [{"type":"Size","name":"60 x 30cm Black"}, …]
  p_qty int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_variants jsonb;
  v_new jsonb := '[]'::jsonb;
  v_item jsonb;
  v_opt jsonb;
  v_pos int := 0;
  v_claimed int[] := '{}';
  v_match int;
begin
  if p_qty is null or p_qty <= 0 then
    select shop_variants into v_variants from products where id = p_product_id;
    return coalesce(v_variants, '[]'::jsonb);
  end if;

  select shop_variants into v_variants from products where id = p_product_id for update;

  -- No options on this product: the product count is the only count there is.
  if v_variants is null or jsonb_typeof(v_variants) <> 'array' then
    update products
    set inventory_quantity = greatest(coalesce(inventory_quantity, 0) - p_qty, 0)
    where id = p_product_id;
    return '[]'::jsonb;
  end if;

  -- Claim one POSITION per chosen option. The catalogue really does hold two
  -- options spelled alike, and matching purely on the name took a piece off
  -- both of them for a single sale.
  if p_options is not null and jsonb_typeof(p_options) = 'array' then
    for v_opt in select * from jsonb_array_elements(p_options) loop
      v_match := null;
      for v_pos in 0 .. jsonb_array_length(v_variants) - 1 loop
        if not (v_pos = any(v_claimed))
           and coalesce(v_variants -> v_pos ->> 'type', 'Other') = coalesce(v_opt ->> 'type', 'Other')
           and v_variants -> v_pos ->> 'name' = v_opt ->> 'name'
           and (v_variants -> v_pos) ? 'stockCount'
        then
          v_match := v_pos;
          exit;
        end if;
      end loop;
      if v_match is not null then
        v_claimed := v_claimed || v_match;
      end if;
    end loop;
  end if;

  for v_pos in 0 .. jsonb_array_length(v_variants) - 1 loop
    v_item := v_variants -> v_pos;
    if v_pos = any(v_claimed) then
      v_item := jsonb_set(
        v_item,
        '{stockCount}',
        to_jsonb(greatest(coalesce((v_item ->> 'stockCount')::int, 0) - p_qty, 0))
      );
    end if;
    v_new := v_new || jsonb_build_array(v_item);
  end loop;

  -- Once for the sale, however many options it covered.
  update products
  set shop_variants = v_new,
      inventory_quantity = greatest(coalesce(inventory_quantity, 0) - p_qty, 0)
  where id = p_product_id;

  return v_new;
end;
$$;

grant execute on function public.decrement_variant_options(uuid, jsonb, int) to anon, authenticated;

-- ── Proof it is in ───────────────────────────────────────────────────────────
select
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'decrement_variant_options') as new_function_found,
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'decrement_variant_stock') as old_function_kept,
  has_function_privilege('anon',
    'public.decrement_variant_options(uuid, jsonb, int)', 'execute') as guests_may_run_it;
