/**
 * Can a buyer who is NOT signed in actually get an order recorded?
 *
 * This is the failure that lost KES 5,600 on 12 Dec 2026: a guest is allowed
 * to create an order but not to read one, and asking for the new row back made
 * Postgres refuse the whole insert. Run against the live database with the
 * public key only — exactly what a buyer's browser has.
 *
 *   node scripts/verify/test-guest-order.mjs
 *
 * Anything it writes, it deletes again with the admin key.
 */
import fs from 'node:fs';

const env = Object.fromEntries(
  fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)
    .filter(l => l.includes('=') && !l.trim().startsWith('#'))
    .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const U = env.VITE_SUPABASE_URL, ANON = env.VITE_SUPABASE_ANON_KEY, K = env.SUPABASE_SERVICE_ROLE_KEY;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${extra ? ' — ' + extra : ''}`); }
};
const guest = { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json' };
const admin = { apikey: K, Authorization: `Bearer ${K}`, 'Content-Type': 'application/json' };

const REF = `SELFTEST-${Date.now()}`;
const row = {
  client_name: 'SELF TEST — safe to delete', product_name: 'SELF TEST', quantity: 1,
  total_kes: 1, is_paid: true, payment_status: 'Paid', status: 'Order Placed',
  paystack_reference: REF, progress: 0,
};

console.log('\nA guest placing an order');

// 1. The insert the website now does: no RETURNING clause.
const ins = await fetch(`${U}/rest/v1/invoices`, {
  method: 'POST', headers: { ...guest, Prefer: 'return=minimal' }, body: JSON.stringify(row),
});
ok('a guest can create an order', ins.status === 201, `HTTP ${ins.status} ${(await ins.text()).slice(0, 120)}`);

// 2. It really landed, and the database numbered it.
const [made] = await (await fetch(`${U}/rest/v1/invoices?select=id,invoice_number&paystack_reference=eq.${REF}`, { headers: admin })).json();
ok('the order is in the table', !!made);
ok('the database gave it an LG number', /^LG\d+$/.test(made?.invoice_number || ''), made?.invoice_number);

// 3. The website reads the number back the safe way.
const tracked = await (await fetch(`${U}/rest/v1/rpc/track_order`, {
  method: 'POST', headers: guest, body: JSON.stringify({ code: REF }),
})).json();
ok('a guest can read its number back through track_order',
  Array.isArray(tracked) && tracked[0]?.invoice_number === made?.invoice_number);

// 4. And still cannot read the table itself.
const peek = await fetch(`${U}/rest/v1/invoices?select=client_name,client_email&limit=1`, { headers: guest });
const peeked = await peek.json();
ok('a guest still cannot read other people\'s orders', Array.isArray(peeked) && peeked.length === 0);

// 5. Is the every-option deduction installed yet?
const fn = await fetch(`${U}/rest/v1/rpc/decrement_variant_options`, {
  method: 'POST', headers: guest,
  body: JSON.stringify({ p_product_id: '00000000-0000-0000-0000-000000000000', p_options: [], p_qty: 0 }),
});
console.log(fn.status === 404
  ? '  note add_variant_options_deduction.sql has NOT been run yet — checkout still deducts only the first option'
  : '  ok   decrement_variant_options is installed, so every chosen option comes off');
if (fn.status !== 404) pass++;

// Clean up.
const del = await fetch(`${U}/rest/v1/invoices?paystack_reference=eq.${REF}`, {
  method: 'DELETE', headers: { ...admin, Prefer: 'return=representation' },
});
const gone = await del.json();
ok('the test order was cleaned up', Array.isArray(gone) && gone.length === 1);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
