/**
 * Record the shop sales whose stock moved but whose money never did.
 *
 * Before "Bought" wrote an invoice, marking an enquiry as sold took the pieces
 * off the shelf and stopped there — so real sales sat outside every revenue
 * figure. This walks the enquiries already marked `bought`, and writes the
 * paid invoice each one should have had.
 *
 * Safe to run twice: an enquiry already stamped `[invoice:…]` is skipped, so
 * the same pegboard can never be invoiced a second time.
 *
 *   node scripts/record-past-shop-sales.mjs          # show what it would do
 *   node scripts/record-past-shop-sales.mjs --write  # do it
 *
 * Stock is deliberately NOT touched: these pieces left the shelf months or
 * days ago and the counts already reflect that. This is money only.
 */
import fs from 'node:fs';

const WRITE = process.argv.includes('--write');

const env = Object.fromEntries(
  fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)
    .filter(l => l.includes('=') && !l.trim().startsWith('#'))
    .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));

const URL = env.VITE_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL || !KEY) { console.error('Missing Supabase settings in .env.local'); process.exit(1); }

const api = async (path, init = {}) => {
  const res = await fetch(`${URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
};

const money = (n) => `KES ${Number(n).toLocaleString('en-US')}`;
const STAMP = /\[invoice:([^\]]+)\]/;

const bought = await api('product_enquiries?select=*&status=eq.bought&order=created_at.asc');
console.log(`${bought.length} sale${bought.length === 1 ? '' : 's'} marked bought.\n`);

let done = 0, skipped = 0, missing = 0;

for (const e of bought) {
  const when = (e.created_at || '').slice(0, 10);
  const label = `${when}  ${e.product_name}${e.variant ? ' — ' + e.variant : ''}`;

  if (STAMP.test(e.admin_notes || '')) {
    console.log(`SKIP  ${label}\n      already recorded as ${STAMP.exec(e.admin_notes)[1]}\n`);
    skipped++;
    continue;
  }

  const received = Math.round((Number(e.unit_price_kes) || 0) * (e.quantity || 1));
  if (received <= 0) {
    console.log(`LEFT  ${label}\n      no price was quoted, so there is nothing to record. Add it by hand.\n`);
    missing++;
    continue;
  }

  if (!WRITE) {
    console.log(`WOULD ${label}\n      record ${money(received)} as a paid invoice dated ${when}\n`);
    done++;
    continue;
  }

  // The sale date, not today's — otherwise September's money lands in December.
  const [inv] = await api('invoices', {
    method: 'POST',
    body: JSON.stringify({
      client_name: 'Walk-in customer',
      product_name: `${e.product_name}${e.variant ? ' — ' + e.variant : ''}`,
      quantity: e.quantity || 1,
      total_kes: received,
      amount_paid_kes: received,
      is_paid: true,
      payment_status: 'Paid',
      status: 'Delivered & Completed',
      progress: 100,
      created_at: e.created_at,
      delivery_note: 'Sold off the shelf — paid outside the website.',
    }),
  });

  const number = inv?.invoice_number;
  if (!number) { console.log(`FAIL  ${label}\n      the invoice came back without a number\n`); continue; }

  const note = `${(e.admin_notes || '').replace(STAMP, '').trim()} [invoice:${number}]`.trim();
  await api(`product_enquiries?id=eq.${e.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ admin_notes: note }),
  });

  console.log(`DONE  ${label}\n      ${money(received)} recorded as ${number}, dated ${when}\n`);
  done++;
}

console.log(WRITE
  ? `Recorded ${done}. Skipped ${skipped} already done${missing ? `, ${missing} with no price` : ''}.`
  : `Would record ${done}. ${skipped} already done${missing ? `, ${missing} with no price` : ''}. Re-run with --write.`);
