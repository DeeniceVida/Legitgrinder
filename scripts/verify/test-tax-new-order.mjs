/**
 * The tax check on the New Order form. Pure: no network.
 *
 *  - a draft invoice is read exactly as the Tax tab will read it once saved;
 *  - what is missing is listed while he types (fee, buying price, M-Pesa code,
 *    eTIMS), most serious first;
 *  - tapping a deal type is saved with the invoice, so the order is confirmed,
 *    not guessed, and the figures it was checked with are the ones saved.
 *
 *   npx esbuild scripts/verify/tax-entry.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/taxEngine.built.mjs
 *   node scripts/verify/test-tax-new-order.mjs
 */
import {
  DEFAULT_TAX_SETTINGS, checkNewOrder, taxRowForNewInvoice, applyRow, orderFromInvoice, orderFigures,
} from './taxEngine.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok, got) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what, got === undefined ? '' : `→ got ${JSON.stringify(got)}`); }
};
const TODAY = '2026-12-20';
const S = { ...DEFAULT_TAX_SETTINGS, ownerKraPin: 'A000000000X' };
const ids = c => c.todo.map(t => t.id);
const PRODUCTS = [{ id: 'p1', name: 'Pegboard', availability: 'Available Locally' }];

const draft = (over = {}) => ({
  id: 'draft', invoiceNumber: '', clientName: 'Woodshark Ventures', clientWhatsapp: '254700000000',
  productName: '1x CNC router', quantity: 1, items: [{ name: 'CNC router', quantity: 1, priceKES: 1000000 }],
  totalKES: 1000000, buyingPriceKES: 0, shippingFeeKES: 0, logisticsCostKES: 0, serviceFeeKES: 0,
  isPaid: false, paymentStatus: 'Unpaid', amountPaidKES: 0, createdAt: '2026-12-20T09:00:00.000Z', currency: 'KES',
  status: 'Pending', lastUpdate: '', ...over,
});

// 1. Import job typed with no fee: the fee is the one thing he must add.
let c = checkNewOrder(draft(), [], S, { type: null }, TODAY);
check('import job reads as AGENT', c.order.type === 'AGENT', c.order.type);
check('no fee → "fee" is a must', c.todo[0]?.id === 'fee' && c.todo[0].level === 'must', c.todo);
check('unpaid → not a sale yet, no payment-code or eTIMS nag', !ids(c).includes('payment_code') && !ids(c).includes('etims'), ids(c));
check('named client → nothing to identify', !ids(c).includes('who'), ids(c));

// 2. Same order with the service fee line and paid in full: income = fee, eTIMS = fee.
const withFee = draft({
  items: [{ name: 'CNC router', quantity: 1, priceKES: 1000000 }, { name: 'Service fee', quantity: 1, priceKES: 10000 }],
  totalKES: 1010000, isPaid: true, paymentStatus: 'Paid', amountPaidKES: 1010000,
});
c = checkNewOrder(withFee, [], S, { type: null }, TODAY);
check('fee line → income 10,000', c.figures.income === 10000, c.figures);
check('fee line → eTIMS covers the fee only', c.figures.etimsShouldCover === 10000, c.figures.etimsShouldCover);
check('paid → sale', c.isSale);
check('paid, no code → asks for the M-Pesa code', ids(c).includes('payment_code'), ids(c));
check('paid, no eTIMS → reminds to issue it, with his PIN', ids(c).includes('etims') && /A000000000X/.test(c.todo.find(t => t.id === 'etims').text), c.todo);
check('no "fee" nag once the fee is in', !ids(c).includes('fee'), ids(c));
check('the most serious first (should before later)', c.todo.findIndex(t => t.id === 'payment_code') < c.todo.findIndex(t => t.id === 'etims'));

// 3. M-Pesa code + eTIMS number typed → nothing left.
c = checkNewOrder({ ...withFee, paystackReference: 'QWX982M21' }, [], S, { type: null, etimsInvoiceNo: 'KRA-0042' }, TODAY);
check('code + eTIMS → nothing left to do', c.todo.length === 0, c.todo);
let row = taxRowForNewInvoice(c, { type: null, etimsInvoiceNo: 'KRA-0042' }, 'inv-1', TODAY);
check('eTIMS number saved with amount and date', row && row.invoiceId === 'inv-1' && row.etimsInvoiceNo === 'KRA-0042'
  && row.etimsAmountKsh === 10000 && row.etimsIssuedAt === TODAY, row);
check('no type tapped → type not saved (stays as the invoice reads)', row && row.type === undefined, row);

// 4. Nothing chosen and nothing extra → no row at all (the invoice says it all).
c = checkNewOrder(withFee, [], S, { type: null }, TODAY);
check('nothing chosen → no tax row', taxRowForNewInvoice(c, { type: null }, 'inv-1', TODAY) === null);

// 5. Tapping AGENT is saved so the order shows as confirmed, and reads the same in the Tax tab.
c = checkNewOrder(withFee, [], S, { type: 'AGENT' }, TODAY);
row = taxRowForNewInvoice(c, { type: 'AGENT' }, 'inv-1', TODAY);
check('tapped type saved', row && row.type === 'AGENT', row);
const inTab = applyRow(orderFromInvoice({ ...withFee, id: 'inv-1' }, [], S), { id: 'r', ...row });
check('Tax tab reads it as confirmed AGENT', inTab.type === 'AGENT' && inTab.typeGuessed === false, inTab);
check('Tax tab income matches the form', orderFigures(inTab, S).income === c.figures.income, [orderFigures(inTab, S).income, c.figures.income]);

// 6. A shop product: reads as STOCK, wants the buying price.
const peg = draft({ productName: 'Pegboard', items: [{ name: 'Pegboard', quantity: 2, priceKES: 30000 }], totalKES: 60000, isPaid: true, paymentStatus: 'Paid', amountPaidKES: 60000 });
c = checkNewOrder(peg, PRODUCTS, S, { type: null }, TODAY);
check('shop product → STOCK', c.order.type === 'STOCK', c.order.type);
check('no buying price → "cost" is a must', c.todo[0]?.id === 'cost' && c.todo[0].level === 'must', c.todo);
check('STOCK eTIMS covers the whole sale', c.figures.etimsShouldCover === 60000, c.figures.etimsShouldCover);
c = checkNewOrder({ ...peg, buyingPriceKES: 23480 }, PRODUCTS, S, { type: null }, TODAY);
check('buying price in → profit 36,520', c.figures.profit === 36520 && !ids(c).includes('cost'), c.figures);

// 7. Tapping AGENT on something that matches a shop product: reads its lines as an import job,
//    and the saved row keeps that split so the Tax tab agrees.
const pegAgent = draft({ productName: 'Pegboard', items: [{ name: 'Pegboard', quantity: 1, priceKES: 30000 }, { name: 'Service fee', quantity: 1, priceKES: 4050 }], totalKES: 34050, isPaid: true, paymentStatus: 'Paid', amountPaidKES: 34050 });
c = checkNewOrder(pegAgent, PRODUCTS, S, { type: 'AGENT' }, TODAY);
check('AGENT tap on shop product → income is the fee', c.order.type === 'AGENT' && c.figures.income === 4050, [c.order.type, c.figures.income]);
check('guessed type remembered as STOCK', c.guessedType === 'STOCK', c.guessedType);
row = taxRowForNewInvoice(c, { type: 'AGENT' }, 'inv-2', TODAY);
const tab2 = applyRow(orderFromInvoice({ ...pegAgent, id: 'inv-2' }, PRODUCTS, S), { id: 'r', ...row });
check('Tax tab (with catalogue) agrees: fee 4,050', orderFigures(tab2, S).income === 4050, orderFigures(tab2, S));

// 8. Tapping STOCK on an import-looking order: buying price becomes the cost.
const own = draft({ productName: '1x Office chair', items: [{ name: 'Office chair', quantity: 1, priceKES: 25000 }], totalKES: 25000, buyingPriceKES: 14000, isPaid: true, paymentStatus: 'Paid', amountPaidKES: 25000 });
c = checkNewOrder(own, [], S, { type: 'STOCK' }, TODAY);
check('STOCK tap → whole sale is turnover', c.figures.turnover === 25000, c.figures);
check('STOCK tap → buying price is the cost (profit 11,000)', c.figures.profit === 11000, c.figures);
row = taxRowForNewInvoice(c, { type: 'STOCK' }, 'inv-3', TODAY);
const tab3 = applyRow(orderFromInvoice({ ...own, id: 'inv-3' }, [], S), { id: 'r', ...row });
check('Tax tab agrees on the STOCK profit', orderFigures(tab3, S).profit === 11000, orderFigures(tab3, S));

// 9. Shipping only: needs the agent's charge; income = client charge − agent charge.
const ship = draft({ productName: 'Shipping for client parcel', items: [{ name: 'Shipping fee', quantity: 1, priceKES: 18000 }], totalKES: 18000, isPaid: true, paymentStatus: 'Paid', amountPaidKES: 18000 });
c = checkNewOrder(ship, [], S, { type: 'SHIPPING_ONLY' }, TODAY);
check('shipping, no agent charge → must', c.todo[0]?.id === 'agent_charge', c.todo);
c = checkNewOrder(ship, [], S, { type: 'SHIPPING_ONLY', agentChargeKsh: '12,500' }, TODAY);
check('shipping 18,000 − 12,500 → income 5,500', c.figures.income === 5500, c.figures);
row = taxRowForNewInvoice(c, { type: 'SHIPPING_ONLY', agentChargeKsh: '12,500' }, 'inv-4', TODAY);
check('shipping row saves both charges', row.clientChargeKsh === 18000 && row.agentChargeKsh === 12500, row);

// 10. Walk-in with no contact → lands in "To identify", so say so.
c = checkNewOrder(draft({ clientName: 'Walk-in customer', clientWhatsapp: '' }), [], S, { type: null }, TODAY);
check('walk-in, no contact → "who"', ids(c).includes('who'), ids(c));

// 11. Before the eTIMS start date: no eTIMS reminder.
c = checkNewOrder({ ...withFee, createdAt: '2020-01-05T09:00:00.000Z', paystackReference: 'X' }, [], { ...S, etimsStartDate: '2024-01-01' }, { type: null }, TODAY);
check('before eTIMS start → no eTIMS reminder', !ids(c).includes('etims'), ids(c));

// 12. USD order converts at his rate.
c = checkNewOrder(draft({ currency: 'USD', totalKES: 1000, items: [{ name: 'Laptop', quantity: 1, priceKES: 900 }, { name: 'Service fee', quantity: 1, priceKES: 100 }] }), [], S, { type: null }, TODAY);
check('USD fee converted to KES', c.figures.income === 100 * S.usdKshRate, c.figures.income);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
