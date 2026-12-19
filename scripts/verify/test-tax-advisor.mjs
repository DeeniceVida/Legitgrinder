/**
 * Phase 4 — what-if deals and what the advisor is sent. Pure: no network.
 *
 *  - a proposed deal is worked out with the same engine as real orders, and the
 *    year is summed again with it in (spec §4.1 worked examples);
 *  - the projection adds a one-off deal ONCE, not scaled up like the year so far;
 *  - "save as a real order" stores only that type's figures, as a quote;
 *  - the advisor gets the year's figures and only the records the question is
 *    about — never a phone, email or KRA PIN, and a client's name only when
 *    the question names them.
 *
 * Bundle first (same bundle as the other tax tests):
 *   npx esbuild scripts/verify/tax-entry.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/taxEngine.built.mjs
 *   node scripts/verify/test-tax-advisor.mjs
 */
import {
  DEFAULT_TAX_SETTINGS, orderFromRow, orderFromInvoice, summariseYear, recordsHealth, incomeTax,
  simulateDeal, dealToRow, dealProblems, whatIfDelta, buildAdvisorContext, relevantOrders, questionMonth, orderRef,
  DEMO_ORDER_ROWS, DEMO_EXPENSES, DEMO_DOCUMENTS, DEMO_UNCLEAR_ROWS,
} from './taxEngine.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok, got) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what, got === undefined ? '' : `→ got ${JSON.stringify(got)}`); }
};

const TODAY = '2026-12-19';
const S = { ...DEFAULT_TAX_SETTINGS, ownerKraPin: 'A000000000X' };
const orders = [...DEMO_ORDER_ROWS, ...DEMO_UNCLEAR_ROWS].map(orderFromRow);
const exp = DEMO_EXPENSES;

// --- what-if: spec §4.1 worked examples ----------------------------------------
{
  const w = simulateDeal(orders, exp, S, { type: 'AGENT', description: '1M machine', itemCostKsh: 1_000_000, serviceFeeKsh: 10_000 }, TODAY);
  const d = whatIfDelta(w.before, w.after);
  check('agent deal 1,000,000 + 10,000 fee: income 10,000', w.figures.income === 10_000, w.figures.income);
  check('…turnover goes up by 10,000 only (client money passes through)', d.turnover === 10_000, d.turnover);
  check('…profit goes up by 10,000', d.profitVerified === 10_000, d.profitVerified);
  check('…eTIMS invoice covers the fee only', w.figures.etimsShouldCover === 10_000, w.figures.etimsShouldCover);
  check('…before is today\'s real year-to-date', w.before.turnover === summariseYear(orders, exp, S, 2026, TODAY).turnover);
  check('…tax after = the engine\'s tax on the new profit', w.after.incomeTaxVerified === incomeTax(w.after.profitVerified, S));

  const off = { ...S, treatDisbursementsAsPassThrough: false };
  const w2 = simulateDeal(orders, exp, off, { type: 'AGENT', description: '1M machine', itemCostKsh: 1_000_000, serviceFeeKsh: 10_000 }, TODAY);
  check('pass-through OFF: the same deal adds 1,010,000 to turnover', whatIfDelta(w2.before, w2.after).turnover === 1_010_000, whatIfDelta(w2.before, w2.after).turnover);
  const noMachine = orders.filter(o => o.key !== 'man:demo-agent-machine');
  const w3 = simulateDeal(noMachine, exp, off, { type: 'AGENT', description: '1M machine', itemCostKsh: 1_000_000, serviceFeeKsh: 10_000 }, TODAY);
  check('…and takes a year that was under the 1M TOT line over it', w3.before.turnover <= S.totLower && w3.crossesTotLine === true, w3.before.turnover);
  check('…a year already over the line doesn\'t count as crossing', w2.before.turnover > S.totLower && w2.crossesTotLine === false);

  const st = simulateDeal(orders, exp, S, { type: 'STOCK', description: '2 pegboards', salePriceKsh: 30_000, qty: 2, unitLandedCostKsh: 11_740 }, TODAY);
  check('stock: 2 × 30,000 → revenue 60,000', st.figures.income === 60_000, st.figures.income);
  check('…COGS 23,480, profit 36,520', st.figures.cogs === 23_480 && st.figures.profit === 36_520, st.figures);
  check('…eTIMS = full 60,000', st.figures.etimsShouldCover === 60_000);
  check('…year profit up 36,520', whatIfDelta(st.before, st.after).profitVerified === 36_520);

  const sh = simulateDeal(orders, exp, S, { type: 'SHIPPING_ONLY', description: '1 CBM', clientChargeKsh: 80_000, agentChargeKsh: 67_000 }, TODAY);
  check('shipping-only: margin 13,000 is the income', sh.figures.income === 13_000, sh.figures.income);

  // Projection: a one-off is added once.
  const pd = whatIfDelta(w.projectedBefore, w.projectedAfter);
  check('projection: a one-off 10,000 fee adds 10,000 by year end, not a scaled-up amount', pd.turnover === 10_000 && pd.profitVerified === 10_000, pd);

  // A deal dated next year is worked out against next year.
  const ny = simulateDeal(orders, exp, S, { type: 'AGENT', description: 'Jan deal', date: '2027-01-10', serviceFeeKsh: 5_000 }, TODAY);
  check('a deal dated 2027 is run against 2027', ny.year === 2027 && ny.before.turnover === 0 && ny.after.turnover === 5_000, ny.after);

  check('nothing saved: the order list is untouched', orders.length === DEMO_ORDER_ROWS.length + DEMO_UNCLEAR_ROWS.length);
}

// --- what-if: checks before working it out ---------------------------------------
{
  check('agent deal with no fee is refused', dealProblems({ type: 'AGENT', description: 'x', itemCostKsh: 5000 }).length === 1);
  check('stock deal with no price is refused', dealProblems({ type: 'STOCK', description: 'x' }).length === 1);
  check('shipping where the agent costs more than the client pays is flagged',
    dealProblems({ type: 'SHIPPING_ONLY', description: 'x', clientChargeKsh: 50_000, agentChargeKsh: 60_000 }).some(p => /loss/.test(p)));
  check('a bad date is refused', dealProblems({ type: 'AGENT', description: 'x', serviceFeeKsh: 1, date: '19/12/2026' }).length === 1);
  check('a complete deal passes', dealProblems({ type: 'AGENT', description: 'x', serviceFeeKsh: 1000 }).length === 0);
}

// --- "save as a real order" -------------------------------------------------------
{
  const row = dealToRow({ type: 'AGENT', description: 'Machine', clientName: 'Demo Client Z', itemCostKsh: 1_000_000, serviceFeeKsh: 10_000, salePriceKsh: 99 }, TODAY);
  check('saved as a quote (no money has changed hands yet)', row.status === 'quoted');
  check('…dated today', row.date === TODAY);
  check('…only the agent figures are kept', row.serviceFeeKsh === 10_000 && row.itemCostKsh === 1_000_000 && row.salePriceKsh === undefined, row);
  const back = orderFromRow({ ...row, id: 'x' });
  check('…and reads back as the same deal', back.type === 'AGENT' && back.serviceFeeKsh === 10_000 && back.description === 'Machine');
  const st = dealToRow({ type: 'STOCK', description: 'Boards', salePriceKsh: 30_000, qty: 2 }, TODAY);
  check('stock with no landed cost saves the cost as blank (still to fill in)', st.unitLandedCostKsh === null && st.qty === 2, st);
}

// --- picking the records a question is about ------------------------------------------
{
  check('"December" means December of the year on screen', questionMonth('What paperwork am I missing for December?', 2026, TODAY) === '2026-12');
  check('"this month"', questionMonth('sales this month', 2026, TODAY) === '2026-12');
  check('"last month"', questionMonth('what about last month', 2026, TODAY) === '2026-11');
  check('"Nov 2025" keeps its year', questionMonth('my Nov 2025 sales', 2026, TODAY) === '2025-11');
  check('"may" as an ordinary word is not a month', questionMonth('I may take this order', 2026, TODAY) === null);
  check('…but "in May" is', questionMonth('what did I sell in May', 2026, TODAY) === '2026-05');

  const dec = relevantOrders('What paperwork am I missing for December?', orders, 2026, TODAY);
  check('a December question brings December\'s orders', dec.length > 0 && dec.every(r => r.order.date.startsWith('2026-12')), dec.map(r => r.order.date));
  const peg = relevantOrders('Classify a 2-pegboard deal', orders, 2026, TODAY);
  check('"pegboard" finds the pegboard sale', peg.some(r => /pegboard/i.test(r.order.description)), peg.map(r => r.order.description));
  check('…without bringing in the client\'s name', peg.every(r => !r.byName));
  const named = relevantOrders('What did Demo Client A buy?', orders, 2026, TODAY);
  check('naming a client finds their order, marked as asked by name', named.some(r => r.order.clientName === 'Demo Client A' && r.byName));
  const tot = relevantOrders('How close am I to the 1M TOT line?', orders, 2026, TODAY);
  check('a TOT question brings no individual orders', tot.length === 0, tot.map(r => r.order.key));
  const focus = relevantOrders('Is this right?', orders, 2026, TODAY, 'man:demo-agent-machine');
  check('the open order is always included, first', focus[0]?.order.key === 'man:demo-agent-machine');
}

// --- what is sent: figures yes, personal details no ----------------------------------
{
  const inv = orderFromInvoice({
    id: 'inv-1', invoiceNumber: 'LG100099', clientName: 'Jane Wanjiku', clientWhatsapp: '0712345678', clientEmail: 'jane@example.com',
    productName: 'Pegboard 232x41', items: [], isPaid: true, totalKES: 30_000, amountPaidKES: 30_000, buyingPriceKES: 0,
    shippingFeeKES: 0, logisticsCostKES: 0, serviceFeeKES: 0, createdAt: '2026-12-05T09:00:00Z', currency: 'KES',
  }, [], S);
  const all = [...orders, inv];
  const y = summariseYear(all, exp, S, 2026, TODAY);
  const health = recordsHealth(all, exp, DEMO_DOCUMENTS, S, 2026);
  const ctx = (question, extra = {}) => buildAdvisorContext({ question, orders: all, expenses: exp, settings: S, summary: y, health, year: 2026, today: TODAY, ...extra });

  const c1 = ctx('What paperwork am I missing for December?');
  const t1 = JSON.stringify(c1);
  check('December question: LG100099 is sent', c1.relevantOrders.some(o => o.ref === 'LG100099'));
  check('…its phone number is not', !t1.includes('0712345678'));
  check('…its email is not', !t1.includes('jane@example.com'));
  check('…nor the client\'s name (not asked about)', !t1.includes('Wanjiku'));
  check('…nor his KRA PIN — only that it is set', !t1.includes('A000000000X') && c1.settings.ownerKraPinSet === true);
  check('…the year figures match the dashboard', c1.yearToDate.turnover === Math.round(y.turnover) && c1.yearToDate.incomeTaxVerified === Math.round(y.incomeTaxVerified));
  check('…TOT line distance is given', c1.yearToDate.turnoverLeftBeforeTotLine === S.totLower - Math.round(y.turnover));
  check('…paperwork items for December are listed', c1.recordsHealth.some(f => (f['itemsIn_2026-12'] || []).length > 0), c1.recordsHealth);
  check('…and LG100099 carries its own paperwork flags', (c1.relevantOrders.find(o => o.ref === 'LG100099')?.paperworkFlags || []).length > 0);
  check('…health items name orders by invoice number, not client', !JSON.stringify(c1.recordsHealth).includes('Jane'));

  const c2 = ctx('Did Jane Wanjiku pay for the pegboard?');
  const t2 = JSON.stringify(c2);
  check('naming the client: her name is sent with her order', c2.relevantOrders.some(o => o.ref === 'LG100099' && o.client === 'Jane Wanjiku'));
  check('…but still no phone or email', !t2.includes('0712345678') && !t2.includes('jane@example.com'));

  const c3 = ctx('How close am I to the 1M TOT line?');
  check('TOT question: no orders sent at all', c3.relevantOrders.length === 0);
  check('…no client names anywhere', !/Demo Client|Jane/.test(JSON.stringify(c3)));

  const w = simulateDeal(all, exp, S, { type: 'AGENT', description: '1M machine', itemCostKsh: 1_000_000, serviceFeeKsh: 10_000 }, TODAY);
  const c4 = ctx('If I take this 1M machine order with a 10,000 fee, how does it change my tax estimate?', { whatIf: w });
  check('what-if is sent with its before/after', c4.whatIf?.yearToDate.change.turnover === 10_000, c4.whatIf?.yearToDate.change);
  check('the whole context stays small (under 40 KB)', t1.length < 40_000 && JSON.stringify(c4).length < 40_000, t1.length);
  check('orderRef falls back for a typed-in order', orderRef(orders[0]).startsWith('manual '));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
