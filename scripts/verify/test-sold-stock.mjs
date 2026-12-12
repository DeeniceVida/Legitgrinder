/**
 * Which invoices belong in Sold Stock, and which stay in Order Control.
 *
 * Getting this wrong is quiet and expensive in both directions: an import job
 * that slips into Sold Stock stops being tracked and chased, and a shop sale
 * left in Order Control asks for a status and a review request it will never
 * have. The second half of this file checks the live data, because the rule is
 * only worth anything if it sorts his real invoices correctly.
 *
 * Bundle first:
 *   npx esbuild utils/shopSale.ts --format=esm --platform=neutral \
 *     --outfile=scripts/verify/shopSale.built.mjs
 */
import fs from 'node:fs';
import { isShopSale, isImportOrder, shopSalesOf, SHOP_SALE_NOTE } from './shopSale.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what); }
};

// --- the rule ---------------------------------------------------------------
check('the note recordShopSale writes marks a shop sale',
  isShopSale({ deliveryNote: SHOP_SALE_NOTE }) === true);
check('a note added afterwards does not lose the sale',
  isShopSale({ deliveryNote: `${SHOP_SALE_NOTE} Collected by his driver.` }) === true);
check('capitals do not matter',
  isShopSale({ deliveryNote: 'SOLD OFF THE SHELF, cash' }) === true);
check('an ordinary delivery note is an import order',
  isShopSale({ deliveryNote: 'Deliver to Westlands, call on arrival' }) === false);
check('no delivery note at all is an import order',
  isShopSale({}) === false);
check('isImportOrder is the exact opposite',
  isImportOrder({ deliveryNote: SHOP_SALE_NOTE }) === false && isImportOrder({}) === true);
check('shopSalesOf keeps only the shelf sales',
  shopSalesOf([{ deliveryNote: SHOP_SALE_NOTE }, {}, { deliveryNote: 'to Kisumu' }]).length === 1);

// A shop sale must never be mistaken for an import just because it was
// delivered — every shop sale is marked Delivered the moment it is recorded.
check('being marked delivered does not make it an import',
  isShopSale({ status: 'Delivered & Completed', deliveryNote: SHOP_SALE_NOTE }) === true);

// --- against the live invoices ----------------------------------------------
const env = Object.fromEntries(
  fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)
    .filter(l => l.includes('=') && !l.trim().startsWith('#'))
    .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));

const res = await fetch(
  `${env.VITE_SUPABASE_URL}/rest/v1/invoices?select=invoice_number,product_name,delivery_note,total_kes`,
  { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } });

if (!res.ok) {
  console.log('\nSKIP  live check — could not read invoices');
} else {
  // The catalogue is half the rule now: a website sale carries no note, so
  // what decides it is whether the thing bought is something he stocks.
  const liveProducts = (await (await fetch(
    `${env.VITE_SUPABASE_URL}/rest/v1/products?select=name,stock_status`,
    { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } },
  )).json()).map(r => ({ name: r.name, availability: r.stock_status }));

  const live = (await res.json()).map(r => ({
    invoiceNumber: r.invoice_number,
    productName: r.product_name,
    deliveryNote: r.delivery_note || undefined,
    totalKES: r.total_kes,
  }));
  const shelf = shopSalesOf(live, liveProducts);
  const imports = live.filter(i => isImportOrder(i, liveProducts));

  console.log(`\n  ${live.length} invoices: ${shelf.length} sold stock, ${imports.length} import orders`);
  for (const s of shelf) console.log(`    shelf  ${s.invoiceNumber}  ${String(s.productName).slice(0, 44)}`);

  check('every invoice lands on exactly one side', shelf.length + imports.length === live.length);
  check('the three recorded sales are all in Sold Stock',
    ['LG100041', 'LG100042', 'LG100043'].every(n => shelf.some(s => s.invoiceNumber === n)));
  check('the 12 Dec website sale is in Sold Stock too, with no note to mark it',
    shelf.some(s => s.invoiceNumber === 'LG100050'));
  check('no import order was swept into Sold Stock',
    shelf.every(s => /pegboard/i.test(s.productName || '')));
}


// ── Added after the catalogue became part of the rule ───────────────────────
// A website purchase writes no delivery note, so "is it one of the few things
// he keeps in stock" is the only honest test. And these take an extra
// argument now, which .filter() will happily fill with the array index.
{
  const shelf = [
    { id: 'p1', name: 'Pegboard - Desk Organizer', availability: 'Available Locally' },
    { id: 'p2', name: 'Autool Garage tools', availability: 'Import on Order' },
  ];
  const inv = (o) => ({ id: o.id, invoiceNumber: o.id, clientName: 'x', status: 'Order Placed',
    progress: 0, lastUpdate: '', isPaid: true, paymentStatus: 'Paid', ...o });

  const web = inv({ id: 'LG100050', productName: 'Pegboard - Desk Organizer — 60 x 30cm Black, Container White' });
  const imported = inv({ id: 'LG100040', productName: 'Autool Garage tools' });
  const oneOff = inv({ id: 'LG100039', productName: 'Apple iPad Pro 11" & Apple pencil 2nd Gen' });
  const noted = inv({ id: 'LG100043', productName: 'Anything at all', deliveryNote: SHOP_SALE_NOTE });

  check('a website sale of a shelf item is a shop sale', isShopSale(web, shelf) === true);
  check('an import-on-order product is not', isShopSale(imported, shelf) === false);
  check('a product not in the catalogue is not', isShopSale(oneOff, shelf) === false);
  check('the written note still counts on its own', isShopSale(noted, shelf) === true);
  check('without a catalogue only the note counts', isShopSale(web) === false);
  check('passed straight to .filter() it does not throw',
    JSON.stringify([web, imported, noted].filter(isShopSale).map(i => i.invoiceNumber)) === JSON.stringify(['LG100043']));
  check('with the catalogue, filter picks up the website sale',
    JSON.stringify([web, imported, noted].filter(i => isShopSale(i, shelf)).map(i => i.invoiceNumber)) === JSON.stringify(['LG100050', 'LG100043']));
  check('and Order Control keeps only the import jobs',
    JSON.stringify([web, imported, noted].filter(i => isImportOrder(i, shelf)).map(i => i.invoiceNumber)) === JSON.stringify(['LG100040']));
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
