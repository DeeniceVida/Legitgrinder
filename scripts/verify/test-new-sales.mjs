/**
 * The rules behind the "something just sold" alert.
 *
 *   npx esbuild utils/newSales.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/newSales.built.mjs
 *   node scripts/verify/test-new-sales.mjs
 */
import { isSelfServeSale, paidOnline, unseenSales, whenItSold, paidInFull, tabTitle } from './newSales.built.mjs';

let pass = 0, fail = 0;
const ok = (label, got, want) => {
  const good = JSON.stringify(got) === JSON.stringify(want);
  if (good) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`); }
};

const inv = (o) => ({ id: o.id, invoiceNumber: o.id, clientName: 'x', productName: o.product || 'thing',
  status: 'Order Placed', progress: 0, lastUpdate: o.at || '', isPaid: !!o.paid,
  paymentStatus: o.paid ? 'Paid' : 'Unpaid', ...o });

console.log('\nWhich sales are worth interrupting him for');
ok('a customer who paid online counts',
  isSelfServeSale(inv({ id: 'a', paystackReference: 'T482600056960781', totalKES: 5600, amountPaidKES: 5600, paid: true })), true);
ok('a sale he typed in himself does not — no payment reference',
  isSelfServeSale(inv({ id: 'b', totalKES: 14000, amountPaidKES: 14000, paid: true })), false);
ok('a Paystack order with nothing paid yet does not',
  isSelfServeSale(inv({ id: 'c', paystackReference: 'T482600056960782', totalKES: 50000, amountPaidKES: 0 })), false);
ok('a part payment DOES count — a deposit is still money in',
  isSelfServeSale(inv({ id: 'd', paystackReference: 'T482600056960783', totalKES: 50000, amountPaidKES: 20000 })), true);
ok('paid in full with no amount recorded still counts',
  isSelfServeSale(inv({ id: 'e', paystackReference: 'T482600056960784', totalKES: 3000, paid: true })), true);

console.log('\nHis own M-Pesa codes must never alert him');
ok('an M-Pesa code pasted into the reference field is not a website sale',
  isSelfServeSale(inv({ id: 'm1', paystackReference: 'UKH7K2G9IO', totalKES: 18600, amountPaidKES: 11700 })), false);
ok('a bank-style code is not either',
  isSelfServeSale(inv({ id: 'm2', paystackReference: '000FTIM26348D408', totalKES: 41900, amountPaidKES: 26800 })), false);
ok('free text he typed is not either',
  isSelfServeSale(inv({ id: 'm3', paystackReference: 'Trans ID: 019788', totalKES: 842, amountPaidKES: 751 })), false);
ok('a bare run of digits is not either',
  isSelfServeSale(inv({ id: 'm4', paystackReference: '17968271050136', totalKES: 135950, amountPaidKES: 116275 })), false);
ok("Paystack's own shape is recognised", paidOnline(inv({ id: 'p', paystackReference: 'T482600056960784' })), true);
ok('a short T code is not', paidOnline(inv({ id: 'q', paystackReference: 'T12345' })), false);
ok('a missing reference is not', paidOnline(inv({ id: 'r' })), false);

console.log('\nWhat he has not seen yet');
const list = [
  inv({ id: 'old',   paystackReference: 'T482600056960785', totalKES: 100, paid: true, createdAt: '2026-12-10T09:00:00Z' }),
  inv({ id: 'new1',  paystackReference: 'T482600056960786', totalKES: 200, paid: true, createdAt: '2026-12-12T12:34:00Z' }),
  inv({ id: 'new2',  paystackReference: 'T482600056960787', totalKES: 300, paid: true, createdAt: '2026-12-12T15:34:00Z' }),
  inv({ id: 'mine',  paystackReference: 'UKH7K2G9IO', totalKES: 400, paid: true, createdAt: '2026-12-12T16:00:00Z' }),
];
ok('only what arrived since he last looked',
  unseenSales(list, '2026-12-11T00:00:00Z').map(i => i.id), ['new2', 'new1']);
ok('newest first', unseenSales(list, null).map(i => i.id), ['new2', 'new1', 'old']);
ok('nothing is unseen once he has caught up',
  unseenSales(list, '2026-12-13T00:00:00Z').map(i => i.id), []);
ok('a rubbish "last seen" shows everything rather than hiding it',
  unseenSales(list, 'not-a-date').map(i => i.id), ['new2', 'new1', 'old']);
ok('an invoice with no date at all is skipped, not crashed on',
  unseenSales([inv({ id: 'z', paystackReference: 'T482600056960788', totalKES: 1, paid: true })], null).map(i => i.id), []);

console.log('\nWhen it sold, in his words');
const now = new Date('2026-12-12T18:00:00+03:00');
ok('today', whenItSold(inv({ id: 'a', createdAt: '2026-12-12T15:34:00+03:00' }), now), 'today at 3:34pm');
ok('yesterday', whenItSold(inv({ id: 'b', createdAt: '2026-12-11T09:02:00+03:00' }), now), 'yesterday at 9:02am');
ok('further back carries the day',
  whenItSold(inv({ id: 'c', createdAt: '2026-12-09T16:15:00+03:00' }), now), 'Wed 9 Dec at 4:15pm');
ok('no date says so plainly', whenItSold(inv({ id: 'd' }), now), 'date unknown');

console.log('\nPaid in full, or a deposit');
ok('the whole amount', paidInFull(inv({ id: 'a', totalKES: 5600, amountPaidKES: 5600 })), true);
ok('a deposit', paidInFull(inv({ id: 'b', totalKES: 50000, amountPaidKES: 20000 })), false);
ok('a shilling of rounding is still in full', paidInFull(inv({ id: 'c', totalKES: 5600, amountPaidKES: 5599 })), true);

console.log('\nThe browser tab');
ok('one sale', tabTitle(1), '(1) SALE — LegitGrinder Admin');
ok('three sales', tabTitle(3), '(3) SALES — LegitGrinder Admin');
ok('none leaves the title alone', tabTitle(0), 'LegitGrinder Admin');

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
