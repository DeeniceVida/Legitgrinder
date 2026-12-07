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
  const live = (await res.json()).map(r => ({
    invoiceNumber: r.invoice_number,
    productName: r.product_name,
    deliveryNote: r.delivery_note || undefined,
    totalKES: r.total_kes,
  }));
  const shelf = shopSalesOf(live);
  const imports = live.filter(isImportOrder);

  console.log(`\n  ${live.length} invoices: ${shelf.length} sold stock, ${imports.length} import orders`);
  for (const s of shelf) console.log(`    shelf  ${s.invoiceNumber}  ${String(s.productName).slice(0, 44)}`);

  check('every invoice lands on exactly one side', shelf.length + imports.length === live.length);
  check('the three recorded sales are all in Sold Stock',
    ['LG100041', 'LG100042', 'LG100043'].every(n => shelf.some(s => s.invoiceNumber === n)));
  check('no import order was swept into Sold Stock',
    shelf.every(s => /pegboard/i.test(s.productName || '')));
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
