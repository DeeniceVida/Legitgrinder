/**
 * The bookkeeping rules behind "Bought" in Admin → Stock → WhatsApp enquiries.
 *
 * What these protect:
 *   - a sale whose money was recorded must never be offered for recording again
 *     (that would invoice the same pegboard twice), and
 *   - a note the owner typed himself must survive being stamped with an
 *     invoice number.
 *
 * Bundle first (enquiries.ts pulls in the Supabase client, so its env is
 * stubbed — nothing here touches the network):
 *   npx esbuild services/enquiries.ts --bundle --format=esm --platform=node \
 *     --define:import.meta.env.VITE_SUPABASE_URL='"http://local.test"' \
 *     --define:import.meta.env.VITE_SUPABASE_ANON_KEY='"test"' \
 *     --outfile=scripts/verify/enquiries.built.mjs
 */
import { saleInvoiceOf, moneyMissing, noteForInvoice } from './enquiries.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what); }
};

const enq = (over = {}) => ({
  id: 'e1', productName: 'Pegboard', quantity: 1,
  status: 'bought', stockAdjusted: true, createdAt: new Date().toISOString(),
  ...over,
});

// --- reading the invoice back out -------------------------------------------
check('finds the invoice number in a stamped note',
  saleInvoiceOf(enq({ adminNotes: '[invoice:LG100041]' })) === 'LG100041');
check('finds it when the owner wrote something first',
  saleInvoiceOf(enq({ adminNotes: 'paid cash at the shop [invoice:LG100041]' })) === 'LG100041');
check('finds it when the note continues afterwards',
  saleInvoiceOf(enq({ adminNotes: '[invoice:LG100041] delivered by boda' })) === 'LG100041');
check('no note means no invoice', saleInvoiceOf(enq({})) === undefined);
check('an unrelated note is not mistaken for one',
  saleInvoiceOf(enq({ adminNotes: 'he said he would pay on Friday' })) === undefined);
check('a half-written marker matches nothing',
  saleInvoiceOf(enq({ adminNotes: '[invoice:' })) === undefined);

// --- which sales still need the money recording -----------------------------
check('a bought sale with no invoice is money missing', moneyMissing(enq({})) === true);
check('a bought sale with an invoice is not',
  moneyMissing(enq({ adminNotes: '[invoice:LG100041]' })) === false);
check('a lost enquiry is never money missing',
  moneyMissing(enq({ status: 'lost' })) === false);
check('an open enquiry is never money missing',
  moneyMissing(enq({ status: 'open' })) === false);

// --- stamping the note ------------------------------------------------------
check('stamps an empty note', noteForInvoice(undefined, 'LG100041') === '[invoice:LG100041]');
check('keeps what the owner typed',
  noteForInvoice('paid cash at the shop', 'LG100041') === 'paid cash at the shop [invoice:LG100041]');
check('replaces an old stamp rather than stacking two',
  noteForInvoice('paid cash [invoice:LG100001]', 'LG100041') === 'paid cash [invoice:LG100041]');
check('re-stamping leaves exactly one marker',
  (noteForInvoice(noteForInvoice('x', 'LG100001'), 'LG100041').match(/\[invoice:/g) || []).length === 1);

// The round trip is the one that matters: stamp it, and the UI must then agree
// the money is recorded, or it will offer to invoice the same sale again.
const stamped = enq({ adminNotes: noteForInvoice('sold to Maurice', 'LG100041') });
check('round trip — stamped, then read back', saleInvoiceOf(stamped) === 'LG100041');
check('round trip — no longer offered for recording', moneyMissing(stamped) === false);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
