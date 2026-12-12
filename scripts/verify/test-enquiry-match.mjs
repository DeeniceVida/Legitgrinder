/**
 * Matching a WhatsApp tap to the sale it became, so he is not asked twice.
 *
 *   npx esbuild utils/enquiryMatch.ts --bundle --format=esm --platform=node \
 *     --define:import.meta.env.VITE_SUPABASE_URL='"http://local.test"' \
 *     --define:import.meta.env.VITE_SUPABASE_ANON_KEY='"test"' \
 *     --outfile=scripts/verify/enquiryMatch.built.mjs
 *   node scripts/verify/test-enquiry-match.mjs
 */
import { saleForEnquiry, answeredAlready, optionsAskedAbout } from './enquiryMatch.built.mjs';

let pass = 0, fail = 0;
const ok = (label, got, want) => {
  const good = JSON.stringify(got) === JSON.stringify(want);
  if (good) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`); }
};

const tap = (o) => ({ id: o.id, productName: 'Pegboard - Desk Organizer', quantity: 1,
  status: 'open', stockAdjusted: false, ...o });
const sale = (o) => ({ id: o.no, invoiceNumber: o.no, clientName: 'x', status: 'Order Placed',
  progress: 0, lastUpdate: '', isPaid: true, paymentStatus: 'Paid', ...o });

console.log('\nReading the options out of a tap');
ok('one group', optionsAskedAbout('Size: 60 x 30cm Black'), ['60 x 30cm black']);
ok('two groups', optionsAskedAbout('Size: 60 x 30cm Black, Bundle: Container White'),
  ['60 x 30cm black', 'container white']);
ok('no options at all', optionsAskedAbout(undefined), []);

console.log('\nHis three real open taps, against his real invoices');
const invoices = [
  sale({ no: 'LG100043', productName: 'Pegboard - Desk Organizer — Size: 90 x 60cm (Jumbo) White',
    totalKES: 14000, amountPaidKES: 14000, createdAt: '2026-12-07T10:32:00Z' }),
  sale({ no: 'LG100045', productName: 'Pegboard - Desk Organizer — 90 x 60cm (Jumbo) White',
    totalKES: 13000, amountPaidKES: 13000, createdAt: '2026-12-11T08:11:00Z' }),
  sale({ no: 'LG100050', productName: 'Pegboard - Desk Organizer — 60 x 30cm Black, Container White',
    totalKES: 5600, amountPaidKES: 5600, createdAt: '2026-12-12T12:34:00Z' }),
];
const taps = [
  tap({ id: 'e1', variant: 'Size: 60 x 30cm Black', createdAt: '2026-12-12T12:33:00Z' }),
  tap({ id: 'e2', variant: 'Size: 60 x 30cm Black', createdAt: '2026-12-12T12:30:00Z' }),
  tap({ id: 'e3', variant: 'Size: 90 x 60cm (Jumbo) White', createdAt: '2026-12-09T12:45:00Z' }),
];
ok('the 3:33pm tap became the 3:34pm sale', saleForEnquiry(taps[0], invoices)?.invoiceNumber, 'LG100050');
ok('so did the 3:30pm tap — same customer, two taps', saleForEnquiry(taps[1], invoices)?.invoiceNumber, 'LG100050');
ok('the 9 Dec jumbo tap became the 11 Dec sale', saleForEnquiry(taps[2], invoices)?.invoiceNumber, 'LG100045');
ok('all three clear at once', answeredAlready(taps, invoices).map(m => [m.enquiry.id, m.sale.invoiceNumber]),
  [['e1', 'LG100050'], ['e2', 'LG100050'], ['e3', 'LG100045']]);

console.log('\nWhat must NOT be matched');
ok('a sale from BEFORE the tap is not it',
  saleForEnquiry(tap({ id: 'x', variant: 'Size: 90 x 60cm (Jumbo) White', createdAt: '2026-12-09T12:45:00Z' }),
    [invoices[0]])?.invoiceNumber, undefined);
ok('a sale more than a week later is not it',
  saleForEnquiry(tap({ id: 'x', variant: 'Size: 60 x 30cm Black', createdAt: '2026-12-01T09:00:00Z' }),
    [invoices[2]])?.invoiceNumber, undefined);
ok('a different option is not it',
  saleForEnquiry(tap({ id: 'x', variant: 'Size: 120 x 30cm White', createdAt: '2026-12-12T12:00:00Z' }),
    [invoices[2]])?.invoiceNumber, undefined);
ok('a different product is not it',
  saleForEnquiry(tap({ id: 'x', productName: 'Magnetic Selfie Screen', createdAt: '2026-12-12T12:00:00Z' }),
    [invoices[2]])?.invoiceNumber, undefined);
ok('an unpaid order is not a sale',
  saleForEnquiry(taps[0], [sale({ no: 'LG999', productName: 'Pegboard - Desk Organizer — 60 x 30cm Black, Container White',
    totalKES: 5600, amountPaidKES: 0, isPaid: false, createdAt: '2026-12-12T12:34:00Z' })])?.invoiceNumber, undefined);
ok('a tap with no date is skipped, not crashed on',
  saleForEnquiry(tap({ id: 'x', variant: 'Size: 60 x 30cm Black', createdAt: '' }), invoices)?.invoiceNumber, undefined);
ok('a tap he has already answered is left alone',
  answeredAlready([tap({ id: 'done', status: 'bought', variant: 'Size: 60 x 30cm Black', createdAt: '2026-12-12T12:33:00Z' })],
    invoices).length, 0);
ok('a tap with nothing matching stays open for him to answer',
  answeredAlready([tap({ id: 'x', variant: 'Size: 120 x 30cm White', createdAt: '2026-12-12T12:00:00Z' })],
    invoices).length, 0);

console.log('\nTwo taps, two separate sales — each takes the nearer one');
const two = [
  sale({ no: 'A', productName: 'Pegboard - Desk Organizer — 60 x 30cm Black',
    totalKES: 4950, amountPaidKES: 4950, createdAt: '2026-12-10T10:00:00Z' }),
  sale({ no: 'B', productName: 'Pegboard - Desk Organizer — 60 x 30cm Black',
    totalKES: 4950, amountPaidKES: 4950, createdAt: '2026-12-14T10:00:00Z' }),
];
ok('the 10 Dec tap takes the 10 Dec sale',
  saleForEnquiry(tap({ id: 'p', variant: 'Size: 60 x 30cm Black', createdAt: '2026-12-10T09:00:00Z' }), two)?.invoiceNumber, 'A');
ok('the 13 Dec tap takes the 14 Dec sale',
  saleForEnquiry(tap({ id: 'q', variant: 'Size: 60 x 30cm Black', createdAt: '2026-12-13T09:00:00Z' }), two)?.invoiceNumber, 'B');

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
