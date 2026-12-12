/**
 * Does decrement_variant_options really take EVERY chosen option off, once?
 *
 * Creates a throwaway product, exercises the function on it, then deletes it.
 * No real catalogue row is touched. Run after add_variant_options_deduction.sql.
 *
 *   node scripts/verify/test-variant-options-rpc.mjs
 */
import fs from 'node:fs';
const env = Object.fromEntries(
  fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)
    .filter(l => l.includes('=') && !l.trim().startsWith('#'))
    .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const U = env.VITE_SUPABASE_URL, K = env.SUPABASE_SERVICE_ROLE_KEY, ANON = env.VITE_SUPABASE_ANON_KEY;
const admin = { apikey: K, Authorization: `Bearer ${K}`, 'Content-Type': 'application/json' };
const guest = { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json' };

let pass = 0, fail = 0;
const ok = (label, got, want) => {
  const good = JSON.stringify(got) === JSON.stringify(want);
  if (good) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`); }
};

// Mirrors the real pegboard, duplicate option names and all.
const variants = [
  { name: '60 x 30cm Black', type: 'Size', priceKES: 4950, stockCount: 2 },
  { name: 'Twin Rack White', type: 'Size', priceKES: 7000, stockCount: 4 },
  { name: 'Twin Rack White', type: 'Size', priceKES: 7000, stockCount: 4 },
  { name: 'Untracked White', type: 'Size', priceKES: 5000 },
  { name: 'Container White', type: 'Bundle', priceKES: 650, stockCount: 5 },
];

const [made] = await (await fetch(`${U}/rest/v1/products`, {
  method: 'POST', headers: { ...admin, Prefer: 'return=representation' },
  body: JSON.stringify({
    name: 'ZZ SELF TEST — safe to delete', price_kes: 4950, inventory_quantity: 11,
    shop_variants: variants, stock_status: 'In Stock', category: 'Test',
  }),
})).json();

const cleanup = async () => {
  const r = await fetch(`${U}/rest/v1/products?id=eq.${made.id}`, {
    method: 'DELETE', headers: { ...admin, Prefer: 'return=representation' } });
  return (await r.json()).length;
};

try {
  const call = async (options, qty, headers = guest) => {
    const r = await fetch(`${U}/rest/v1/rpc/decrement_variant_options`, {
      method: 'POST', headers,
      body: JSON.stringify({ p_product_id: made.id, p_options: options, p_qty: qty }),
    });
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    return r.json();
  };
  const state = async () => {
    const [p] = await (await fetch(`${U}/rest/v1/products?select=inventory_quantity,shop_variants&id=eq.${made.id}`, { headers: admin })).json();
    return { total: p.inventory_quantity, counts: (p.shop_variants || []).map(v => v.stockCount ?? null) };
  };

  console.log('\nA board and a container, bought together, as a guest');
  await call([{ type: 'Size', name: '60 x 30cm Black' }, { type: 'Bundle', name: 'Container White' }], 1);
  let s = await state();
  ok('the board came off', s.counts[0], 1);
  ok('the container came off too', s.counts[4], 4);
  ok('the product count dropped ONCE, not twice', s.total, 10);
  ok('nothing else moved', [s.counts[1], s.counts[2], s.counts[3]], [4, 4, null]);

  console.log('\nTwo options spelled exactly alike');
  await call([{ type: 'Size', name: 'Twin Rack White' }], 1);
  s = await state();
  ok('only the first one lost a piece', [s.counts[1], s.counts[2]], [3, 4]);
  ok('the product count dropped once', s.total, 9);

  console.log('\nBoth of the identical options, in one sale');
  await call([{ type: 'Size', name: 'Twin Rack White' }, { type: 'Size', name: 'Twin Rack White' }], 1);
  s = await state();
  ok('each of them lost one', [s.counts[1], s.counts[2]], [2, 3]);
  ok('the product count still dropped only once', s.total, 8);

  console.log('\nEdge cases');
  await call([{ type: 'Size', name: 'Untracked White' }], 1);
  s = await state();
  ok('an option with no count stays untracked', s.counts[3], null);
  ok('the product count still moves for the sale', s.total, 7);

  await call([{ type: 'Size', name: 'No Such Option' }], 1);
  s = await state();
  ok('an option that does not exist changes no counts', s.counts, [1, 2, 3, null, 4]);

  await call([{ type: 'Size', name: '60 x 30cm Black' }], 5);
  s = await state();
  ok('a count never goes below zero', s.counts[0], 0);

  const before = (await state()).total;
  await call([{ type: 'Size', name: '60 x 30cm Black' }], 0);
  ok('a quantity of zero changes nothing', (await state()).total, before);

  console.log('');
  ok('the test product was cleaned up', await cleanup(), 1);
} catch (err) {
  fail++;
  console.log(`  FAIL threw — ${err.message}`);
  console.log(`  cleanup removed ${await cleanup()} test product(s)`);
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
