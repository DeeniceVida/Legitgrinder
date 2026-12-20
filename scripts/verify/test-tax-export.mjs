/**
 * Phase 5 — the accountant's pack. Pure: no network, no files.
 *
 *  - the year pack's totals are the Tax tab's own year figures (summariseYear);
 *  - a month pack holds only that month, and twelve months add up to the year;
 *  - agent deals show the fee as income and the goods money as passed through;
 *  - eTIMS list catches missing invoices and an agent eTIMS for the full amount;
 *  - quotes / cancelled / personal sit in "Not counted" with the reason;
 *  - personal spending is never listed; the CSV quotes commas and quotes.
 *
 *   npx esbuild scripts/verify/tax-entry.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/taxEngine.built.mjs
 *   node scripts/verify/test-tax-export.mjs
 */
import {
  DEFAULT_TAX_SETTINGS, orderFromRow, summariseYear, recordsHealth, incomeTax, turnoverTax,
  buildExportPack, toCsv, monthsWithRecords, periodLabel, DISCLAIMER, ACCOUNTANT_QUESTIONS,
  DEMO_ORDER_ROWS, DEMO_EXPENSES, DEMO_DOCUMENTS, DEMO_UNCLEAR_ROWS,
} from './taxEngine.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok, got) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what, got === undefined ? '' : `→ got ${JSON.stringify(got)}`); }
};

const TODAY = '2026-12-20';
const S = { ...DEFAULT_TAX_SETTINGS, ownerKraPin: 'A000000000X' };
const extra = [
  // An agent deal whose eTIMS was made out for the whole amount (the mistake to catch).
  { id: 'x-agent-full', date: '2026-12-20', clientName: 'Woodshark Ventures', type: 'AGENT', description: 'CNC router', status: 'paid_in_full',
    itemCostKsh: 1_000_000, passthroughShippingKsh: 0, serviceFeeKsh: 50_000, etimsInvoiceNo: 'KRA-FULL-1', etimsAmountKsh: 1_050_000 },
  // A cancelled order that still has an eTIMS invoice.
  { id: 'x-cancel', date: '2026-12-20', clientName: 'Cancel Co, Ltd', type: 'STOCK', description: 'Desk "XL"', status: 'cancelled',
    salePriceKsh: 20_000, qty: 1, unitLandedCostKsh: 9_000, etimsInvoiceNo: 'KRA-CXL-9', etimsAmountKsh: 20_000 },
  // A quote in March.
  { id: 'x-quote', date: '2026-03-04', clientName: 'Maybe Ltd', type: 'AGENT', description: 'Laptop quote', status: 'quoted',
    itemCostKsh: 150_000, serviceFeeKsh: 7_500 },
];
const orders = [...DEMO_ORDER_ROWS, ...DEMO_UNCLEAR_ROWS, ...extra].map(orderFromRow);
const exp = [...DEMO_EXPENSES,
  { id: 'x-personal', date: '2026-12-02', amountKsh: 4_321, channel: 'mpesa_personal', category: 'other', description: 'SECRET family dinner',
    orderKey: null, hasEtimsWithMyPin: false, isImportWithCustomsRecord: false, tag: 'personal' }];
const docs = DEMO_DOCUMENTS;
const health = recordsHealth(orders, exp, docs, S, 2026);
const pack = (period, s = S) => buildExportPack({ orders, expenses: exp, docs, health, settings: s, period, today: TODAY });

// --- the year pack agrees with the Tax tab --------------------------------------
const Y = pack({ year: 2026 });
const ys = summariseYear(orders, exp, S, 2026, TODAY);
check('year: order count = Tax tab', Y.totals.orders === ys.orderCount, [Y.totals.orders, ys.orderCount]);
check('year: turnover = Tax tab', Y.totals.turnover === Math.round(ys.turnover), [Y.totals.turnover, ys.turnover]);
check('year: provable profit = Tax tab', Y.totals.profitVerified === Math.round(ys.profitVerified), [Y.totals.profitVerified, ys.profitVerified]);
check('year: profit if all allowed = Tax tab', Y.totals.profitIfAllAllowed === Math.round(ys.profitIfAllAllowed), [Y.totals.profitIfAllAllowed, ys.profitIfAllAllowed]);
check('year: overheads split = Tax tab', Y.totals.overheadsVerified === Math.round(ys.expensesVerified) && Y.totals.overheadsAtRisk === Math.round(ys.expensesUnverified));
const sum = Object.fromEntries(Y.summary);
check('year: income tax line = engine on provable profit', sum['Income tax — provable costs only'] === Math.round(incomeTax(Y.totals.profitVerified, S)), sum['Income tax — provable costs only']);
check('year: TOT line present and = engine', Object.entries(sum).some(([k, v]) => k.startsWith('Turnover Tax') && v === Math.round(turnoverTax(Y.totals.turnover, S))));
check('year: filing deadline 30 June next year', sum['Filing deadline'] === '2027-06-30');
check('year: owner PIN on the cover', sum['Owner KRA PIN'] === 'A000000000X');
check('year: income schedule ends with a TOTAL row', Y.income.at(-1)['Date'] === 'TOTAL' && Y.income.at(-1)['Turnover (KES)'] === Y.totals.turnover);
check('year: file name', Y.fileStem === 'LegitGrinder-tax-pack-2026', Y.fileStem);
check('disclaimer + 4 questions', Y.disclaimer === DISCLAIMER && Y.questions.length === 4 && Y.questions === ACCOUNTANT_QUESTIONS);

// --- agent deal: fee is income, goods money passed through ----------------------
const wood = Y.income.find(r => r['Client'] === 'Woodshark Ventures');
check('agent: income = fee 50,000', wood && wood['Income (KES)'] === 50_000, wood);
check('agent: passed through 1,000,000', wood && wood['Passed through (KES)'] === 1_000_000);
check('agent: received 1,050,000', wood && wood['Received from client (KES)'] === 1_050_000);
const woodOff = pack({ year: 2026 }, { ...S, treatDisbursementsAsPassThrough: false }).income.find(r => r['Client'] === 'Woodshark Ventures');
check('pass-through OFF: turnover is the whole 1,050,000', woodOff['Turnover (KES)'] === 1_050_000, woodOff['Turnover (KES)']);
check('cover says which way agent deals were counted', /Fee only/.test(sum['Agent deals counted as']));

// --- eTIMS list ------------------------------------------------------------------
const eFull = Y.etims.find(r => r['eTIMS invoice no.'] === 'KRA-FULL-1');
check('eTIMS: agent invoice for the full amount is flagged', eFull && /full amount/.test(eFull['Check']), eFull);
check('eTIMS: should cover = fee', eFull && eFull['Should cover (KES)'] === 50_000);
const eCxl = Y.etims.find(r => r['eTIMS invoice no.'] === 'KRA-CXL-9');
check('eTIMS: cancelled with invoice → credit note', eCxl && /credit note/.test(eCxl['Check']), eCxl);
check('eTIMS: missing invoices counted', Y.totals.etimsMissing === Y.etims.filter(r => /MISSING/.test(r['Check'])).length && Y.totals.etimsMissing >= 0);
check('eTIMS: no pre-eTIMS sale is called missing', Y.etims.filter(r => /MISSING/.test(r['Check'])).every(r => r['Order date'] >= S.etimsStartDate));

// --- not counted -------------------------------------------------------------------
const nq = Y.notCounted.find(r => r['Client'] === 'Maybe Ltd');
check('quote → not counted, with the reason', nq && /Quote/.test(nq['Why not counted']), nq);
const nc = Y.notCounted.find(r => r['Client'] === 'Cancel Co, Ltd');
check('cancelled → not counted, eTIMS shown', nc && nc['Why not counted'] === 'Cancelled' && /KRA-CXL-9/.test(nc['eTIMS issued?']), nc);
check('nothing in Not counted is in the income schedule', Y.notCounted.every(n => !Y.income.some(i => i['Invoice / ref'] === n['Invoice / ref'])));

// --- privacy ------------------------------------------------------------------------
const all = JSON.stringify(Y);
check('personal spending never listed', !all.includes('SECRET family dinner'));
check('…only its total appears', sum["Personal / owner's pay (not deductible, not listed)"] >= 4_321);
check('no phone numbers or emails in the pack', !/\b2547\d{8}\b|@[a-z0-9-]+\.[a-z]/i.test(all));

// --- months --------------------------------------------------------------------------
const months = monthsWithRecords(orders, exp, 2026);
check('months with records found, newest first', months.length > 0 && months[0] === 12 && [...months].sort((a, b) => b - a).join() === months.join(), months);
let mt = 0, mo = 0, mp = 0;
for (let m = 1; m <= 12; m++) { const P = pack({ year: 2026, month: m }); mt += P.totals.turnover; mo += P.totals.orders; mp += P.totals.profitVerified; }
check('twelve months add up to the year: turnover', mt === Y.totals.turnover, [mt, Y.totals.turnover]);
check('…orders', mo === Y.totals.orders, [mo, Y.totals.orders]);
check('…provable profit', Math.abs(mp - Y.totals.profitVerified) <= 12, [mp, Y.totals.profitVerified]);
const D = pack({ year: 2026, month: 12 });
check('December pack holds only December', D.income.filter(r => r['Date'] !== 'TOTAL').every(r => r['Date'].startsWith('2026-12')) && D.expenses.filter(r => r['Date'] !== 'TOTAL').every(r => r['Date'].startsWith('2026-12')));
check('December: file name + label', D.fileStem === 'LegitGrinder-tax-2026-12' && D.periodLabel === 'December 2026', [D.fileStem, D.periodLabel]);
check('December: to-fix only December items', D.toCheck.every(r => !r['Date'] || r['Date'].startsWith('2026-12')));
const Dsum = Object.fromEntries(D.summary);
check('month cover shows year to date', 'Turnover so far' in Dsum && Dsum['Turnover so far'] === Math.round(summariseYear(orders.filter(o => o.date <= TODAY), exp.filter(e => e.date <= TODAY), S, 2026, TODAY).turnover));
check('March pack: the quote is not counted', pack({ year: 2026, month: 3 }).notCounted.some(r => r['Client'] === 'Maybe Ltd'));
check('a month with nothing → empty schedules, no crash', (() => { const P = buildExportPack({ orders: [], expenses: [], docs: [], health: [], settings: S, period: { year: 2025, month: 2 }, today: TODAY }); return P.income.length === 0 && P.totals.turnover === 0; })());
check('period labels', periodLabel({ year: 2026 }).startsWith('Year 2026') && periodLabel({ year: 2026, month: 1 }) === 'January 2026');
check('demo pack is stamped DEMO', (() => { const P = buildExportPack({ orders, expenses: exp, docs, health, settings: S, period: { year: 2026 }, today: TODAY, demo: true }); return P.fileStem.startsWith('DEMO-') && P.summary[0][0] === 'DEMO'; })());

// --- CSV ---------------------------------------------------------------------------
const csv = toCsv(Y.income);
const lines = csv.split('\r\n');
check('CSV: header + one line per row', lines.length === Y.income.length + 1, lines.length);
check('CSV: header has the columns', lines[0].startsWith('Date,Invoice / ref,Client,'));
const csvAll = toCsv(Y.notCounted);
check('CSV: commas and quotes are quoted', csvAll.includes('"Cancel Co, Ltd"') && csvAll.includes('"Desk ""XL"""'), csvAll.split('\r\n').find(l => l.includes('Cancel')));
check('CSV: empty schedule → empty text', toCsv([]) === '');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
