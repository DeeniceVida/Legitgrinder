/**
 * Record a website purchase that Paystack took the money for but the database
 * refused to write, and take off the shelf anything checkout failed to deduct.
 *
 * This existed because of two checkout bugs, both now fixed: a guest's order
 * was rejected outright (see scripts/verify/test-guest-order.mjs), and only
 * the first chosen option was ever deducted. Keep it for the next time a
 * payment and the books disagree.
 *
 * Nothing about any customer is stored in this file — pass it in:
 *
 *   node scripts/rescue-lost-website-sale.mjs \
 *     --ref=T000000000000000 \
 *     --product="Pegboard - Desk Organizer — 60 x 30cm Black, Container White" \
 *     --amount=5600 \
 *     [--email=buyer@example.com] [--paid-at=2026-12-12T15:34:00+03:00] \
 *     [--deduct="Bundle:Container White"] \
 *     [--write]
 *
 * Dry run unless --write is passed. Safe to run twice: the invoice is keyed on
 * the Paystack reference, and the stock fix only happens alongside it — a
 * stock count carries no record of WHY it moved, so an ungated second run
 * would quietly take another piece off the shelf.
 */
import fs from 'node:fs';

const arg = (name) => {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const WRITE = process.argv.includes('--write');

const REF = arg('ref'), PRODUCT = arg('product'), AMOUNT = Number(arg('amount'));
if (!REF || !PRODUCT || !Number.isFinite(AMOUNT) || AMOUNT <= 0) {
  console.error('Need --ref, --product and --amount. See the comment at the top of this file.');
  process.exit(1);
}
const EMAIL = arg('email');
const PAID_AT = arg('paid-at');
// "Bundle:Container White" — the option checkout failed to deduct, if any.
const DEDUCT = (arg('deduct') || '').split(',').map(s => s.trim()).filter(Boolean)
  .map(s => ({ type: s.slice(0, s.indexOf(':')).trim() || 'Other', name: s.slice(s.indexOf(':') + 1).trim() }));

const env = Object.fromEntries(
  fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)
    .filter(l => l.includes('=') && !l.trim().startsWith('#'))
    .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const U = env.VITE_SUPABASE_URL, K = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: K, Authorization: `Bearer ${K}`, 'Content-Type': 'application/json' };
const api = async (path, init = {}) => {
  const r = await fetch(`${U}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${t}`);
  return t ? JSON.parse(t) : null;
};

console.log(WRITE ? '*** WRITING ***\n' : '--- dry run, nothing written (pass --write) ---\n');

// 1. The invoice.
let alreadyDone = false;
const existing = await api(`invoices?select=invoice_number&paystack_reference=eq.${encodeURIComponent(REF)}`);
if (existing.length) {
  console.log(`1. invoice  SKIP — already recorded as ${existing[0].invoice_number}`);
  alreadyDone = true;
} else {
  console.log(`1. invoice  CREATE  KES ${AMOUNT.toLocaleString()}  ${PRODUCT}`);
  if (WRITE) {
    await api('invoices', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        client_name: 'Website customer',
        ...(EMAIL ? { client_email: EMAIL } : {}),
        product_name: PRODUCT,
        quantity: 1,
        total_kes: AMOUNT,
        amount_paid_kes: AMOUNT,
        is_paid: true,
        payment_status: 'Paid',
        status: 'Order Placed',
        progress: 0,
        paystack_reference: REF,
        ...(PAID_AT ? { created_at: PAID_AT } : {}),
      }),
    });
    const [made] = await api(`invoices?select=invoice_number&paystack_reference=eq.${encodeURIComponent(REF)}`);
    console.log(`            written as ${made.invoice_number}`);
  }
}

// 2. Anything checkout failed to take off the shelf.
if (!DEDUCT.length) {
  console.log('2. stock    nothing to correct (no --deduct given)');
  process.exit(0);
}
if (alreadyDone) {
  console.log('2. stock    SKIP — the sale is already recorded, so the stock came off with it');
  process.exit(0);
}

const slug = PRODUCT.split('—')[0].trim().split(' ')[0];
const [prod] = await api(`products?select=id,name,shop_variants&name=ilike.*${encodeURIComponent(slug)}*&limit=1`);
if (!prod) {
  console.log(`2. stock    SKIP — no product matching "${slug}"`);
  process.exit(0);
}
let next = prod.shop_variants || [];
const claimed = new Set();
for (const want of DEDUCT) {
  const at = next.findIndex((v, i) => !claimed.has(i)
    && (v.type || 'Other') === want.type && v.name === want.name && typeof v.stockCount === 'number');
  if (at < 0) { console.log(`2. stock    SKIP — no tracked option "${want.type}: ${want.name}"`); continue; }
  claimed.add(at);
  console.log(`2. stock    ${want.name}: ${next[at].stockCount} → ${Math.max(next[at].stockCount - 1, 0)}`);
  next = next.map((v, i) => i === at ? { ...v, stockCount: Math.max(v.stockCount - 1, 0) } : v);
}
if (WRITE && claimed.size) {
  await api(`products?id=eq.${prod.id}`, {
    method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ shop_variants: next }),
  });
  console.log('            written');
}
