/**
 * Imports (build spec §6): reading statement and sheet cells the way Kenyan
 * banks and M-Pesa write them, mapping columns, never importing a line twice,
 * matching money to orders, and the money-channels totals. Pure — no files,
 * no database; the grids below stand in for what the spreadsheet reader gives.
 *
 * Bundle first (same bundle as the other tax tests):
 *   npx esbuild scripts/verify/tax-entry.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/taxEngine.built.mjs
 *   node scripts/verify/test-tax-import.mjs
 */
import {
  DEFAULT_TAX_SETTINGS as S, parseDate, parseAmount, findHeaderRow, guessStatementMapping, guessSheetMapping,
  rowsToTransactions, rowsToSheetOrders, matchPayment, orderFromInvoice, applyRow, counterparty, similarUntagged, guessExpenseCategory,
  channelMonths, orderFromRow, orderFigures, recordsHealth, summariseYear,
} from './taxEngine.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok, got) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what, got === undefined ? '' : `→ got ${JSON.stringify(got)}`); }
};

// --- dates --------------------------------------------------------------------
check('ISO with time (M-Pesa)', parseDate('2026-03-14 10:22:01') === '2026-03-14', parseDate('2026-03-14 10:22:01'));
check('day first: 14/03/2026', parseDate('14/03/2026') === '2026-03-14');
check('day first wins when both could be: 03/04/2026 is 3 April', parseDate('03/04/2026') === '2026-04-03');
check('month-first only when it must be: 03/14/2026', parseDate('03/14/2026') === '2026-03-14');
check('14-Mar-2026', parseDate('14-Mar-2026') === '2026-03-14', parseDate('14-Mar-2026'));
check('14 March 2026', parseDate('14 March 2026') === '2026-03-14');
check('Mar 14, 2026', parseDate('Mar 14, 2026') === '2026-03-14');
check('two-digit year 14/03/26', parseDate('14/03/26') === '2026-03-14');
check('Excel date number 46095 = 14 Mar 2026', parseDate(46095) === '2026-03-14', parseDate(46095));
check('31 Feb is not a date', parseDate('31/02/2026') === null);
check('words are not a date', parseDate('Opening balance') === null && parseDate('') === null && parseDate(1500) === null);

// --- amounts ------------------------------------------------------------------
check('1,234.50', parseAmount('1,234.50') === 1234.5);
check('(1,234.50) is negative', parseAmount('(1,234.50)') === -1234.5);
check('KES 30,000', parseAmount('KES 30,000') === 30000);
check('-500', parseAmount('-500') === -500);
check('1,000.00 DR is negative', parseAmount('1,000.00 DR') === -1000);
check('blank and dash are nothing', parseAmount('') === null && parseAmount('-') === null && parseAmount(null) === null);
check('text is not an amount', parseAmount('Completed') === null);
check('numbers pass through', parseAmount(4050) === 4050);

// --- an M-Pesa Till statement ------------------------------------------------
const mpesa = [
  ['M-PESA STATEMENT'],
  ['Customer Name:', 'LEGIT GRINDER'],
  ['Statement Period:', '01 Dec 2026 - 19 Dec 2026'],
  [],
  ['Receipt No.', 'Completion Time', 'Details', 'Transaction Status', 'Paid In', 'Withdrawn', 'Balance'],
  ['SLC1ABC123', '2026-12-12 14:03:22', 'Payment from 254712xxx123 - JOHN K', 'Completed', '30,000.00', '', '30,000.00'],
  ['SLC2DEF456', '2026-12-13 09:11:00', 'Merchant Payment to SAFARICOM DATA BUNDLES 4433', 'Completed', '', '1,000.00', '29,000.00'],
  ['SLC3GHI789', '2026-12-13 09:12:00', 'Pay Bill Charge', 'Completed', '', '-23.00', '28,977.00'],
  ['SLC4JKL000', '2026-12-14 10:00:00', 'Payment from 254700xxx999 - MARY W', 'Failed', '5,000.00', '', '28,977.00'],
  ['SLC5MNO111', '2026-12-15 11:00:00', 'Merchant Payment to SAFARICOM DATA BUNDLES 9911', 'Completed', '', '500.00', '28,477.00'],
  ['', '', 'Totals', '', '30,000.00', '1,523.00', ''],
];
{
  const h = findHeaderRow(mpesa, 'statement');
  check('header row found under the account summary', h === 4, h);
  const map = guessStatementMapping(mpesa[h]);
  check('M-Pesa columns guessed', map.reference === 0 && map.date === 1 && map.description === 2 && map.status === 3
    && map.moneyIn === 4 && map.moneyOut === 5 && map.balance === 6 && map.amount === undefined, map);
  const { txns, skipped } = rowsToTransactions(mpesa, h, map, 'till');
  check('4 completed lines kept', txns.length === 4, txns.length);
  check('failed line skipped with its reason', skipped.some(x => /Failed/.test(x.reason)), skipped);
  check('totals line skipped (no date)', skipped.some(x => x.reason === 'no date'), skipped);
  check('money in read as in', txns[0].direction === 'in' && txns[0].amountKsh === 30000);
  check('money out read as out', txns[1].direction === 'out' && txns[1].amountKsh === 1000);
  check('a negative in the out column is still out, positive', txns[2].direction === 'out' && txns[2].amountKsh === 23);
  check('every line starts untagged', txns.every(t => t.tag === null));
  check('fingerprint uses the M-Pesa receipt', txns[0].fingerprint === 'ref|SLC1ABC123|in', txns[0].fingerprint);
  const again = rowsToTransactions(mpesa, h, map, 'till').txns.map(t => t.fingerprint);
  check('re-reading the same file gives the same fingerprints (so the database skips them)',
    JSON.stringify(again) === JSON.stringify(txns.map(t => t.fingerprint)));
  check('payee without codes', counterparty(txns[1].description) === counterparty(txns[3].description)
    && counterparty(txns[1].description) === 'merchant payment to safaricom data bundles', counterparty(txns[1].description));
  const withIds = txns.map((t, i) => ({ ...t, id: `t${i}` }));
  check('same payee offered for tagging together', similarUntagged(withIds[1], withIds).map(x => x.id).join() === 't3');
  check('already-tagged lines are not offered again',
    similarUntagged(withIds[1], withIds.map(t => t.id === 't3' ? { ...t, tag: 'business_expense' } : t)).length === 0);
  check('data bundles guessed as internet & airtime', guessExpenseCategory(txns[1].description) === 'internet_airtime');
  check('pay bill charge guessed as charges', guessExpenseCategory(txns[2].description) === 'bank_mpesa_charges');
}

// --- an I&M bank statement: single signed column, no references, USD ----------
const bank = [
  ['I&M BANK LTD'], ['Account', 'USD SAPPHIRE'],
  ['Transaction Date', 'Value Date', 'Narrative', 'Amount', 'Running Balance'],
  ['02/12/2026', '02/12/2026', 'TT TO GUANGZHOU TRADING CO', '-1,200.00', '3,800.00'],
  ['05/12/2026', '05/12/2026', 'CASH DEPOSIT', '500.00', '4,300.00'],
  ['05/12/2026', '05/12/2026', 'CASH DEPOSIT', '500.00', '4,800.00'],
];
{
  const h = findHeaderRow(bank, 'statement');
  const map = guessStatementMapping(bank[h]);
  check('bank: header + single amount column', h === 2 && map.amount === 3 && map.date === 0 && map.description === 2, { h, map });
  const { txns } = rowsToTransactions(bank, h, map, 'bank_usd', 130);
  check('USD converted at the given rate, original kept', txns[0].amountKsh === 156000 && txns[0].originalAmount === 1200 && txns[0].currency === 'USD', txns[0]);
  check('minus means money out', txns[0].direction === 'out' && txns[1].direction === 'in');
  check('two identical deposits on one day are both kept (balance tells them apart)',
    txns.length === 3 && txns[1].fingerprint !== txns[2].fingerprint, txns.map(t => t.fingerprint));
}

// --- matching payments to orders ---------------------------------------------
{
  const machine = { ...orderFromRow({ id: 'm', date: '2026-12-01', type: 'AGENT', status: 'paid_in_full', itemCostKsh: 200_000, serviceFeeKsh: 4_050 }),
    invoiceNumber: 'LG100050', clientName: 'John K', paymentRef: 'SLC1ABC123' };
  const peg = { ...orderFromRow({ id: 'p', date: '2026-12-10', type: 'STOCK', status: 'deposit_paid', salePriceKsh: 30_000, qty: 2 }),
    clientName: 'Mary W', amountPaidKsh: 30_000 };
  const peg2 = { ...peg, key: 'man:p2', date: '2026-12-11' };
  const byRef = matchPayment({ date: '2026-12-12', amountKsh: 999, direction: 'in', reference: 'slc1abc123' }, [machine, peg], S);
  check('M-Pesa code on the invoice → certain match, whatever the amount', byRef?.orderKey === 'man:m' && byRef.method === 'reference', byRef);
  const byAmount = matchPayment({ date: '2026-12-12', amountKsh: 30_000, direction: 'in', reference: 'XYZ' }, [machine, peg], S);
  check('deposit amount = paid so far → suggested', byAmount?.orderKey === 'man:p' && byAmount.method === 'amount', byAmount);
  check('two orders fit → no guess', matchPayment({ date: '2026-12-12', amountKsh: 30_000, direction: 'in' }, [peg, peg2], S) === null);
  check('too long after the order → no guess', matchPayment({ date: '2027-03-01', amountKsh: 30_000, direction: 'in' }, [peg], S) === null);
  check('money out is never matched to a sale', matchPayment({ date: '2026-12-12', amountKsh: 30_000, direction: 'out', reference: 'SLC1ABC123' }, [machine, peg], S) === null);
  check('full total matches too', matchPayment({ date: '2026-12-05', amountKsh: 204_050, direction: 'in' }, [machine], S)?.orderKey === 'man:m');
}

// --- his invoice sheet -------------------------------------------------------
const sheet = [
  ['LEGIT GRINDER 2026 INVOICES'],
  ['Date', 'Invoice No', 'Client', 'Item', 'Amount Received', 'Cost'],
  ['14/02/2026', 'INV-001', 'Peter M', 'Drill set', '45,000', '38,000'],
  ['20/03/2026', 'INV-002', 'Ann K', 'Ring light', '12,000', ''],
  ['02/04/2026', 'LG100050', 'John K', 'Machine', '204,050', '200,000'],
  ['', '', '', 'TOTAL', '261,050', '238,000'],
];
{
  const h = findHeaderRow(sheet, 'sheet');
  const map = guessSheetMapping(sheet[h]);
  check('sheet columns guessed', h === 1 && map.date === 0 && map.invoiceNo === 1 && map.client === 2 && map.description === 3
    && map.received === 4 && map.cost === 5, { h, map });
  const existing = [{ ...orderFromRow({ id: 'x', date: '2026-04-02', type: 'AGENT', status: 'paid_in_full', itemCostKsh: 200_000, serviceFeeKsh: 4_050 }),
    source: 'invoice', key: 'inv:x', invoiceNumber: 'LG100050', clientName: 'John K' }];
  const { rows, skipped } = rowsToSheetOrders(sheet, h, map, 'AGENT', existing, 'invoices-2026.xlsx');
  check('3 invoices read, totals line skipped', rows.length === 3 && skipped.length === 1, { n: rows.length, skipped });
  const drill = rows[0].order;
  check('cost recorded → fee is received minus cost', drill.serviceFeeKsh === 7_000 && drill.itemCostKsh === 38_000, drill);
  check('no cost → amount received kept and marked missing', rows[1].costMissing && rows[1].order.receivedKsh === 12_000, rows[1]);
  check('an invoice already in the dashboard is spotted', rows[2].duplicateOf === 'LG100050', rows[2].duplicateOf);
  check('where it came from is noted on the order', /invoices-2026\.xlsx, row 3/.test(drill.notes), drill.notes);
  check('re-import fingerprint is stable', rows[0].order.importFingerprint === rowsToSheetOrders(sheet, h, map, 'AGENT', existing, 'other.xlsx').rows[0].order.importFingerprint);

  // How a missing-cost row is counted, and that Records health names it.
  const ann = orderFromRow({ id: 'ann', ...rows[1].order, importId: 'imp1' });
  const f = orderFigures(ann, S);
  check('until a cost is recorded the whole 12,000 counts as income', f.income === 12_000 && f.costMissing && !f.feeMissing, f);
  const y = summariseYear([ann], [], S, 2026, '2026-12-19');
  check('…and in the year totals', y.agentIncome === 12_000 && y.costMissingCount === 1, y.agentIncome);
  const hf = recordsHealth([ann], [], [], S, 2026).find(x => x.id === 'missing_cost');
  check('Records health lists it as an imported row with no cost', hf.items.length === 1 && /imported from your sheet/.test(hf.items[0].detail), hf.items[0]);

  const annCosted = orderFigures(orderFromRow({ id: 'ann', ...rows[1].order, importId: 'imp1', itemCostKsh: 9_500 }), S);
  check('he fills in the cost later → fee is received minus cost (2,500), no longer flagged',
    annCosted.income === 2_500 && !annCosted.costMissing && !annCosted.feeMissing, annCosted);
  const asStock = rowsToSheetOrders(sheet, h, map, 'STOCK', [], 'f.xlsx').rows;
  check('as STOCK: sale = received, cost per unit', asStock[0].order.salePriceKsh === 45_000 && asStock[0].order.unitLandedCostKsh === 38_000);
  const typed = rowsToSheetOrders([['Date', 'Amount Received', 'Cost', 'Type'], ['01/05/2026', '80,000', '67,000', 'Shipping']], 0,
    { date: 0, received: 1, cost: 2, type: 3 }, 'AGENT', [], 'f.xlsx').rows[0].order;
  check('a Type column overrides the default', typed.type === 'SHIPPING_ONLY' && typed.clientChargeKsh === 80_000 && typed.agentChargeKsh === 67_000, typed);
}

// --- filling in dashboard invoices from the sheet -----------------------------
{
  const inv = (o) => orderFromInvoice({ isPaid: true, paymentStatus: 'Paid', items: [], ...o }, [], S);
  const totalOnly = inv({ id: 'a', invoiceNumber: '9337', clientName: 'Sample Ann', totalKES: 66900, createdAt: '2026-03-02T09:00:00Z' });
  const complete = inv({ id: 'b', invoiceNumber: 'LG100060', clientName: 'Sample Bo', totalKES: 30000, createdAt: '2026-03-05T09:00:00Z',
    paystackReference: 'TCX1', items: [{ name: 'Lamp', priceKES: 26000, quantity: 1 }, { name: 'Service fee', priceKES: 4000, quantity: 1 }] });
  const noCode = { ...complete, key: 'inv:c', invoiceId: 'c', invoiceNumber: 'LG100061', paymentRef: undefined, date: '2026-03-08' };
  const unnamed = inv({ id: 'd', invoiceNumber: '2599', clientName: 'Sample Cy', totalKES: 81200, createdAt: '2026-03-18T09:00:00Z' });
  check('an invoice with only a total is marked as having no breakdown', totalOnly.breakdownMissing === true && !complete.breakdownMissing);
  const grid = [
    ['Date', 'Invoice No', 'Client', 'Amount Received', 'Cost', 'M-Pesa code'],
    ['02/03/2026', '9337', 'Sample Ann', '66,900', '60,000', 'SAMPLEREF1'],
    ['05/03/2026', 'LG100060', 'Sample Bo', '30,000', '26,000', ''],
    ['08/03/2026', '', 'Sample Bo', '30,000', '26,000', 'SAMPLEREF3'],
    ['18/03/2026', '', '', '81,200', '75,000', ''],
    ['20/03/2026', 'NEW-1', 'Sample New', '10,000', '8,000', 'SAMPLEREF5'],
  ];
  const map = guessSheetMapping(grid[0]);
  check('the payment-code column is recognised', map.reference === 5 && map.invoiceNo === 1, map);
  const { rows } = rowsToSheetOrders(grid, 0, map, 'AGENT', [totalOnly, complete, noCode, unnamed], 'sheet.xlsx');
  const [r1, r2, r3, r4, r5] = rows;
  check('total-only invoice: the sheet fills cost & fee and the code (sure, invoice no.)',
    r1.fill && r1.fill.confidence === 'high' && r1.fill.patch.itemCostKsh === 60000 && r1.fill.patch.serviceFeeKsh === 6900
    && r1.fill.patch.paymentRef === 'SAMPLEREF1' && r1.fill.fills.join() === 'cost & fee,payment code', r1.fill);
  check('complete invoice with its code: nothing to fill, left out as a duplicate', !r2.fill && r2.duplicateOf === 'LG100060', r2);
  check('invoice with figures but no code: only the code is filled (fairly sure: date, amount, client)',
    r3.fill && r3.fill.fills.join() === 'payment code' && r3.fill.confidence === 'medium' && r3.fill.patch.itemCostKsh === undefined, r3.fill);
  check('no client on the sheet row: a fill marked check', r4.fill && r4.fill.confidence === 'low', r4.fill);
  check('a row not in the dashboard stays a new order, with its code', !r5.fill && !r5.duplicateOf && r5.order.paymentRef === 'SAMPLEREF5');
  const after = applyRow(totalOnly, { id: 'f', ...r1.fill.patch });
  const fa = orderFigures(after, S);
  check('after the fill the invoice counts its fee (6,900) and is no longer flagged',
    fa.income === 6900 && !fa.feeMissing && !after.breakdownMissing
    && recordsHealth([after], [], [], S, 2026).every(f => f.severity === 'optional' || f.items.length === 0), fa);
}

// --- reading more from the invoice itself --------------------------------------
{
  const boxes = orderFromInvoice({ id: 'x', isPaid: true, paymentStatus: 'Paid', items: [], totalKES: 50000, buyingPriceKES: 40000,
    shippingFeeKES: 6000, createdAt: '2026-04-01T09:00:00Z' }, [], S);
  check('buying price + shipping in the boxes, no fee recorded: fee is what is left (4,000)',
    boxes.serviceFeeKsh === 4000 && boxes.itemCostKsh === 40000 && boxes.passthroughShippingKsh === 6000, boxes);
  const exact = orderFromInvoice({ id: 'y', isPaid: true, paymentStatus: 'Paid', items: [], totalKES: 7500, buyingPriceKES: 4400,
    shippingFeeKES: 3100, createdAt: '2026-06-06T09:00:00Z' }, [], S);
  check('nothing is invented when cost + shipping already equal the total', exact.serviceFeeKsh === 0, exact);
  const lineFee = orderFromInvoice({ id: 'z', isPaid: true, paymentStatus: 'Paid', totalKES: 50000, buyingPriceKES: 40000, serviceFeeKES: 1000,
    items: [{ name: 'Item', priceKES: 45000, quantity: 1 }, { name: 'Service fee', priceKES: 5000, quantity: 1 }], createdAt: '2026-04-01T09:00:00Z' }, [], S);
  check('a fee line on the invoice still wins', lineFee.serviceFeeKsh === 5000);
}

// --- money channels + the new health checks ------------------------------------
{
  const t = (o) => ({ id: Math.random().toString(36), channel: 'till', direction: 'in', description: '', fingerprint: '', ...o });
  const txns = [
    t({ date: '2026-12-01', amountKsh: 30_000, tag: 'business_income', orderKey: 'man:p' }),
    t({ date: '2026-12-02', amountKsh: 5_000, tag: 'business_income', orderKey: null }),
    t({ date: '2026-12-03', amountKsh: 200_000, tag: 'client_disbursement' }),
    t({ date: '2026-12-04', amountKsh: 50_000, tag: 'owner_pay', direction: 'out' }),
    t({ date: '2026-12-05', amountKsh: 1_000, tag: null, direction: 'out' }),
    t({ date: '2026-11-05', amountKsh: 700, tag: 'personal', channel: 'bank_kes' }),
  ];
  const cm = channelMonths(txns, 2026);
  const dec = cm.get('till')[11];
  check('Till December: business in 35,000', dec.businessIn === 35_000, dec);
  check('client money kept apart from business', dec.clientIn === 200_000);
  check("owner's pay shown on its own", dec.ownerPay === 50_000 && dec.untagged === 1_000);
  check('each channel separate', cm.get('bank_kes')[10].personal === 700 && !cm.get('till')[10].count);
  const h = recordsHealth([], [], [], S, 2026, txns);
  check('untagged check now live, lists the one untagged line',
    !h.find(x => x.id === 'untagged').pending && h.find(x => x.id === 'untagged').items.length === 1);
  check('business money in with no order is flagged (5,000), the linked one is not',
    h.find(x => x.id === 'income_no_order').items.length === 1 && /5,000/.test(h.find(x => x.id === 'income_no_order').items[0].detail));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
