/**
 * The tax tracker's maths, against the worked examples in the build spec
 * (§4.1) plus the places it can quietly go wrong. Pure — touches nothing.
 *
 * Bundle first:
 *   npx esbuild scripts/verify/tax-entry.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/taxEngine.built.mjs
 *   node scripts/verify/test-tax-engine.mjs
 */
import {
  DEFAULT_TAX_SETTINGS as S, incomeTax, turnoverTax, bandTax, orderFigures, orderFromInvoice,
  orderFromRow, applyRow, buildOrders, summariseYear, DEMO_ORDER_ROWS, DEMO_EXPENSES,
} from './taxEngine.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok, got) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what, got === undefined ? '' : `→ got ${JSON.stringify(got)}`); }
};
const blank = { itemCostKsh: 0, passthroughShippingKsh: 0, serviceFeeKsh: 0, personalFeeKsh: 0, salePriceKsh: 0,
  qty: 1, unitLandedCostKsh: null, clientChargeKsh: 0, agentChargeKsh: 0, excluded: false };
const passOff = { ...S, treatDisbursementsAsPassThrough: false };

// --- §4.1 worked examples --------------------------------------------------
{
  const f = orderFigures({ ...blank, type: 'AGENT', itemCostKsh: 1_000_000, serviceFeeKsh: 10_000 }, S);
  check('agent order: income is the fee only', f.income === 10_000, f.income);
  check('agent order: turnover 10,000 with pass-through on', f.turnover === 10_000, f.turnover);
  check('agent order: eTIMS covers the fee only', f.etimsShouldCover === 10_000, f.etimsShouldCover);
  const g = orderFigures({ ...blank, type: 'AGENT', itemCostKsh: 1_000_000, serviceFeeKsh: 10_000 }, passOff);
  check('agent order, pass-through OFF: turnover is the whole 1,010,000', g.turnover === 1_010_000, g.turnover);
  check('agent order, pass-through OFF: profit still the fee', g.profit === 10_000, g.profit);
}
{
  const f = orderFigures({ ...blank, type: 'STOCK', salePriceKsh: 30_000, qty: 2, unitLandedCostKsh: 11_740 }, S);
  check('stock sale: revenue 60,000', f.income === 60_000, f.income);
  check('stock sale: COGS 23,480', f.cogs === 23_480, f.cogs);
  check('stock sale: profit 36,520', f.profit === 36_520, f.profit);
  check('stock sale: eTIMS invoice = 60,000', f.etimsShouldCover === 60_000, f.etimsShouldCover);
}
check('income tax on 200,000 is 0', incomeTax(200_000, S) === 0, incomeTax(200_000, S));
check('income tax on 288,000 is 0', incomeTax(288_000, S) === 0, incomeTax(288_000, S));
check('income tax on 400,000 is 28,600', incomeTax(400_000, S) === 28_600, incomeTax(400_000, S));
check('bands on 400,000 are 57,400', bandTax(400_000, S.bands) === 57_400, bandTax(400_000, S.bands));
check('TOT on 2,400,000 is 36,000', turnoverTax(2_400_000, S) === 36_000, turnoverTax(2_400_000, S));
check('TOT on 900,000 is 0', turnoverTax(900_000, S) === 0, turnoverTax(900_000, S));

// --- edges -----------------------------------------------------------------
check('TOT on exactly 1,000,000 is 0 (must be ABOVE the line)', turnoverTax(1_000_000, S) === 0);
check('TOT on exactly 25,000,000 still applies', turnoverTax(25_000_000, S) === 375_000);
check('TOT above 25,000,000 is 0', turnoverTax(25_000_001, S) === 0);
check('top band: 10,000,000', bandTax(10_000_000, S.bands) ===
  Math.round(28_800 + 25_000 + 5_612_000 * 0.30 + 3_600_000 * 0.325 + 400_000 * 0.35), bandTax(10_000_000, S.bands));
check('a loss is no tax, not a refund', incomeTax(-50_000, S) === 0);
let prev = -1, dips = 0;
for (let p = 0; p <= 12_000_000; p += 7_919) { const t = incomeTax(p, S); if (t < prev) dips++; prev = t; }
check('income tax never falls as profit grows', dips === 0, dips);
check('a changed rate is honoured (rates come from settings)',
  turnoverTax(2_000_000, { ...S, totRate: 0.03 }) === 60_000);
{
  const f = orderFigures({ ...blank, type: 'STOCK', salePriceKsh: 50_000 }, S);
  check('stock sold with no cost: flagged, not treated as free', f.costMissing && f.profit === 50_000);
  const s = orderFigures({ ...blank, type: 'SHIPPING_ONLY', clientChargeKsh: 240_000, agentChargeKsh: 201_000 }, S);
  check('shipping-only: income is the margin 39,000', s.income === 39_000 && s.turnover === 39_000, s);
  const s2 = orderFigures({ ...blank, type: 'SHIPPING_ONLY', clientChargeKsh: 240_000, agentChargeKsh: 201_000 }, passOff);
  check('shipping-only, pass-through OFF: turnover is what the client paid', s2.turnover === 240_000, s2.turnover);
}

// --- reading his invoices ----------------------------------------------------
const importInv = {
  id: 'i1', invoiceNumber: 'LG1', clientName: 'X', productName: 'Ice cream machine', status: 'Now Shipping',
  progress: 0, lastUpdate: '', isPaid: true, paymentStatus: 'Paid', totalKES: 254_050, amountPaidKES: 254_050,
  createdAt: '2026-08-10T09:00:00Z',
  items: [
    { name: 'Ice cream machine', quantity: 1, priceKES: 200_000 },
    { name: 'Shipping fee', quantity: 1, priceKES: 50_000 },
    { name: 'Service fee', quantity: 1, priceKES: 4_050 },
  ],
};
{
  const o = orderFromInvoice(importInv, [], S);
  check('import invoice reads as AGENT', o.type === 'AGENT' && o.typeGuessed);
  check('import invoice: fee from the Service fee line', o.serviceFeeKsh === 4_050, o.serviceFeeKsh);
  check('import invoice: shipping line is pass-through', o.passthroughShippingKsh === 50_000, o.passthroughShippingKsh);
  check('import invoice: goods are pass-through', o.itemCostKsh === 200_000, o.itemCostKsh);
  check('import invoice: paid → counts', o.status === 'paid_in_full');
}
{
  const shop = { ...importInv, id: 'i2', items: [], totalKES: 30_000, buyingPriceKES: 11_740,
    deliveryNote: 'Sold off the shelf — paid outside the website.' };
  const o = orderFromInvoice(shop, [], S);
  check('shop-sale invoice reads as STOCK with its cost', o.type === 'STOCK' && o.salePriceKsh === 30_000 && o.unitLandedCostKsh === 11_740, o);
  const noCost = orderFromInvoice({ ...shop, buyingPriceKES: 0 }, [], S);
  check('shop sale with no buying price: cost unknown, not zero', noCost.unitLandedCostKsh === null);
}
{
  const usd = { ...importInv, id: 'i3', currency: 'USD', totalKES: 4_725, items: [], serviceFeeKES: 100, buyingPriceKES: 4_625 };
  const o = orderFromInvoice(usd, [], { usdKshRate: 130 });
  check('USD invoice converted at the settings rate', o.serviceFeeKsh === 13_000 && o.itemCostKsh === 4_625 * 130, o);
  check('USD invoice says what it was converted from', /USD/.test(o.convertedFrom || ''));
}
{
  const unpaid = orderFromInvoice({ ...importInv, isPaid: false, paymentStatus: 'Unpaid', amountPaidKES: 0 }, [], S);
  check('an unpaid invoice is only a quote — not counted', unpaid.status === 'quoted');
  const nye = orderFromInvoice({ ...importInv, createdAt: '2025-12-31T22:30:00Z' }, [], S);
  check('dated in Nairobi time (22:30 UTC on 31 Dec is 1 Jan)', nye.date === '2026-01-01', nye.date);
}
{
  const o = orderFromInvoice(importInv, [], S);
  const marked = applyRow(o, { id: 'r1', invoiceId: 'i1', type: 'STOCK', etimsInvoiceNo: 'E1' });
  check('re-marking an import invoice as STOCK makes the whole total the sale',
    marked.type === 'STOCK' && marked.salePriceKsh === 254_050 && !marked.typeGuessed, marked.salePriceKsh);
  const cancelled = applyRow(o, { id: 'r2', invoiceId: 'i1', status: 'cancelled' });
  check('a cancelled order stops counting', summariseYear([cancelled], [], S, 2026, '2026-12-19').orderCount === 0);
  const kept = applyRow(o, { id: 'r3', invoiceId: 'i1', etimsInvoiceNo: 'E9', serviceFeeKsh: null });
  check('blank fields keep the invoice value', kept.serviceFeeKsh === 4_050 && kept.etimsInvoiceNo === 'E9');
  const all = buildOrders([importInv], [], [{ id: 'r4', invoiceId: 'i1', excluded: true }, DEMO_ORDER_ROWS[0]], S);
  check('buildOrders: one per invoice plus hand-typed orders', all.length === 2, all.length);
  check('buildOrders: an excluded invoice is excluded', all.find(x => x.invoiceId === 'i1').excluded === true);
}

// --- the demo year (spec §7) -------------------------------------------------
{
  const orders = DEMO_ORDER_ROWS.map(orderFromRow);
  const y = summariseYear(orders, DEMO_EXPENSES, S, 2026, '2026-12-19');
  check('demo: agent income 10,000', y.agentIncome === 10_000, y.agentIncome);
  check('demo: shipping income 39,000', y.shippingIncome === 39_000, y.shippingIncome);
  check('demo: stock revenue 60,000 / COGS 23,480', y.stockRevenue === 60_000 && y.stockCogs === 23_480, [y.stockRevenue, y.stockCogs]);
  check('demo: turnover 109,000 (fees + margin + stock sales)', y.turnover === 109_000, y.turnover);
  check('demo: gross turnover counts the machine too', y.grossTurnover === 1_310_000, y.grossTurnover);
  check('demo: only the eTIMS rent is a verified cost', y.expensesVerified === 15_000, y.expensesVerified);
  check('demo: airtime + packaging are at risk; owner pay and order-linked costs are not overheads',
    y.expensesUnverified === 5_500, y.expensesUnverified);
  check('demo: profit (provable costs) 70,520', y.profitVerified === 70_520, y.profitVerified);
  check('demo: profit if all allowed 65,020', y.profitIfAllAllowed === 65_020, y.profitIfAllAllowed);
  check('demo: deadline 30 June 2027', y.filingDeadline === '2027-06-30');
  check('demo: 193 days to the deadline from 19 Dec', y.daysToDeadline === 193, y.daysToDeadline);
  check('demo: projection scales by days gone (365/353)', Math.abs(y.projection.factor - 365 / 353) < 1e-9, y.projection.factor);
  check('demo: TOT not crossed', y.totAlert === 0 && y.totTax === 0);
  const past = summariseYear(orders, DEMO_EXPENSES, S, 2026, '2027-03-01');
  check('a finished year is not projected', past.projection.factor === 1);
}
{
  // Set-aside: higher estimate minus what is put aside, spread over the months to the deadline.
  const big = orderFromRow({ id: 'b', date: '2026-06-01', type: 'STOCK', status: 'paid_in_full', salePriceKsh: 2_000_000, unitLandedCostKsh: 1_000_000 });
  const y = summariseYear([big], [], { ...S, setAsideSoFarKsh: 0 }, 2026, '2026-12-31');
  check('turnover past 1M raises the red TOT alert', y.totAlert === 2);
  check('set-aside uses the higher estimate', y.higherEstimate === Math.max(y.projection.totTax, y.projection.incomeTaxVerified));
  check('set-aside spreads it over the months to the deadline',
    y.suggestedMonthlySetAside === Math.ceil(y.higherEstimate / y.monthsToDeadline), [y.suggestedMonthlySetAside, y.higherEstimate, y.monthsToDeadline]);
  const y2 = summariseYear([big], [], { ...S, setAsideSoFarKsh: 10_000_000 }, 2026, '2026-12-31');
  check('already set aside enough → nothing more to put by', y2.suggestedMonthlySetAside === 0);
}

// ── Shipping/fee typed on an agent invoice come OUT of its total (WOODSHARK, LG100056) ──
{
  const wood = { id: 'w1', invoiceNumber: 'LG100056', clientName: 'WOODSHARK VENTURES LIMITED', createdAt: '2026-12-20T12:32:54Z',
    productName: 'Pegboard Set 232 x 41 cm 2 PCS', totalKES: 60000, amountPaidKES: 42000, isPaid: false, paymentStatus: 'Partially Paid',
    currency: 'KES', items: [{ name: 'Pegboard Set 232 x 41 cm 2 PCS', priceKES: 60000, quantity: 1 }] };
  const o = orderFromInvoice(wood, [], S);
  check('woodshark as invoiced: item cost 60,000, no shipping, no fee', o.itemCostKsh === 60000 && o.passthroughShippingKsh === 0 && o.serviceFeeKsh === 0, o);
  check('woodshark remembers its invoice total', o.invoiceTotalKsh === 60000);
  const ship = applyRow(o, { id: 'r', invoiceId: 'w1', passthroughShippingKsh: 20000 });
  check('20,000 shipping typed → item cost becomes 40,000 (not an 80,000 order)', ship.itemCostKsh === 40000 && ship.passthroughShippingKsh === 20000, ship);
  check('… and the three still add up to 60,000', ship.itemCostKsh + ship.passthroughShippingKsh + ship.serviceFeeKsh === 60000);
  const both = applyRow(o, { id: 'r', invoiceId: 'w1', passthroughShippingKsh: 20000, serviceFeeKsh: 5000 });
  check('shipping 20,000 + fee 5,000 → item cost 35,000', both.itemCostKsh === 35000, both);
  check('… fee 5,000 is the income; eTIMS should cover 5,000', orderFigures(both, S).income === 5000 && orderFigures(both, S).etimsShouldCover === 5000, orderFigures(both, S));
  const pers = applyRow(o, { id: 'r', invoiceId: 'w1', passthroughShippingKsh: 20000, serviceFeeKsh: 4000, personalFeeKsh: 1000 });
  check('personal fee also comes out of the total', pers.itemCostKsh === 35000, pers);
  const typed = applyRow(o, { id: 'r', invoiceId: 'w1', itemCostKsh: 30000, passthroughShippingKsh: 20000 });
  check('item cost typed too → his figures are kept as typed', typed.itemCostKsh === 30000 && typed.passthroughShippingKsh === 20000, typed);
  const huge = applyRow(o, { id: 'r', invoiceId: 'w1', passthroughShippingKsh: 90000 });
  check('shipping bigger than the total → item cost 0, never negative', huge.itemCostKsh === 0, huge);
  const etimsOnly = applyRow(o, { id: 'r', invoiceId: 'w1', etimsInvoiceNo: 'KRAMW0001' });
  check('only an eTIMS number typed → the split is left alone', etimsOnly.itemCostKsh === 60000, etimsOnly);
  const asStock = applyRow(o, { id: 'r', invoiceId: 'w1', type: 'STOCK' });
  check('re-marked as stock → sale is still the 60,000 total', asStock.salePriceKsh === 60000, asStock);
  const built = buildOrders([wood], [], [{ id: 'r', invoiceId: 'w1', passthroughShippingKsh: 20000 }], S)[0];
  check('buildOrders agrees: 40,000 + 20,000', built.itemCostKsh === 40000 && built.passthroughShippingKsh === 20000, built);
  const hand = orderFromRow({ id: 'h', date: '2026-12-01', type: 'AGENT', status: 'paid_in_full', itemCostKsh: 10000, passthroughShippingKsh: 5000, serviceFeeKsh: 2000 });
  check('hand-typed orders are untouched (no invoice total to carve from)', hand.itemCostKsh === 10000, hand);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
