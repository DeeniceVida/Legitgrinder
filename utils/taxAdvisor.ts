// What the advisor is sent with each question.
//
// Spec §5.6: the settings, current year-to-date figures and ONLY the records
// the question is about — personal data kept to what the answer needs. So:
// no phone numbers, emails or KRA PINs ever; a client's name only when the
// question names that client (or asks about that one order); everything
// else by its invoice number.

import {
  TaxExpense, TaxOrder, TaxSettings, YearSummary, countsThisYear, expenseVerified, isOverhead, orderFigures, ownerPin,
} from './taxEngine';
import { HealthFlag, HealthRef } from './taxHealth';
import { needsIdentifying } from './taxIdentify';
import { WhatIfResult, whatIfDelta } from './taxWhatIf';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_RE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:\s+(20\d\d))?/i;
const INVOICE_RE = /\b(LG\d{5,}|INV-[A-Z0-9-]+)\b/gi;
// Words too common to pick out a client or a product.
const STOP = new Set(('what which when where whose about would could should their there these those this that with from have your ' +
  'much many tell show give make take does doing done into than then them they will want need still also just only order orders ' +
  'deal deals sale sales client clients price total income turnover profit estimate paperwork missing records record line close ' +
  'month year today invoice invoices etims shilling shillings agent stock shipping change changes how my am the and for').split(' '));

/** The month a question asks about, as YYYY-MM, or null. "December" means December of the year on screen. */
export const questionMonth = (q: string, year: number, today: string): string | null => {
  if (/\bthis month\b/i.test(q)) return today.slice(0, 7);
  if (/\blast month\b/i.test(q)) {
    const y = +today.slice(0, 4), m = +today.slice(5, 7);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  }
  const m = MONTH_RE.exec(q);
  if (!m) return null;
  // "may" is also an ordinary word — only count it with a year or as "in May"/"for May".
  if (/^may$/i.test(m[1]) && !m[2] && !/\b(in|for|of|during)\s+may\b/i.test(q)) return null;
  const idx = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
  return `${m[2] || year}-${String(idx + 1).padStart(2, '0')}`;
};

const words = (s: string) => (s.toLowerCase().match(/[a-z]{4,}/g) || []).filter(w => !STOP.has(w));

/** An order's short name: its invoice number, or the date it was typed in with. */
export const orderRef = (o: TaxOrder) => o.invoiceNumber || (o.source === 'manual' ? `manual ${o.date}` : o.key);

export interface RelevantOrder { order: TaxOrder; byName: boolean }

/**
 * The orders a question is about. The open order first; then invoice numbers it
 * mentions; then a month it names; then client names or products it mentions.
 */
export const relevantOrders = (
  q: string, orders: TaxOrder[], year: number, today: string, focusKey?: string | null, cap = 30,
): RelevantOrder[] => {
  const out = new Map<string, RelevantOrder>();
  const add = (o: TaxOrder, byName = false) => {
    if (out.size >= cap && !out.has(o.key)) return;
    const had = out.get(o.key);
    out.set(o.key, { order: o, byName: byName || !!had?.byName });
  };
  const focus = focusKey ? orders.find(o => o.key === focusKey) : undefined;
  if (focus) add(focus, true);

  const invNos = new Set((q.match(INVOICE_RE) || []).map(s => s.toUpperCase()));
  for (const o of orders) if (o.invoiceNumber && invNos.has(o.invoiceNumber.toUpperCase())) add(o);

  const month = questionMonth(q, year, today);
  if (month) for (const o of orders) if (o.date.startsWith(month)) add(o);

  const qWords = new Set(words(q));
  if (qWords.size) {
    const inYear = orders.filter(o => o.date.startsWith(`${year}-`));
    for (const o of inYear) {
      const nameHit = words(o.clientName || '').some(w => qWords.has(w));
      const productHit = words(o.description || '').some(w => qWords.has(w) || qWords.has(w.replace(/s$/, '')) || qWords.has(`${w}s`));
      if (nameHit || productHit) add(o, nameHit);
    }
  }
  return [...out.values()];
};

const r0 = (n: number) => Math.round(n);

/** One order, as the advisor sees it. */
const compactOrder = (o: TaxOrder, s: TaxSettings, year: number, includeName: boolean, paperwork: string[]) => {
  const f = orderFigures(o, s);
  const amounts = o.type === 'AGENT'
    ? { itemCostKsh: o.itemCostKsh, passthroughShippingKsh: o.passthroughShippingKsh, serviceFeeKsh: o.serviceFeeKsh, personalFeeKsh: o.personalFeeKsh, ...(o.receivedKsh ? { receivedKsh: o.receivedKsh } : {}) }
    : o.type === 'SHIPPING_ONLY'
      ? { clientChargeKsh: o.clientChargeKsh, agentChargeKsh: o.agentChargeKsh }
      : { salePriceKsh: o.salePriceKsh, qty: o.qty, unitLandedCostKsh: o.unitLandedCostKsh };
  return {
    ref: orderRef(o),
    date: o.date,
    ...(includeName && o.clientName ? { client: o.clientName } : {}),
    type: o.type,
    ...(o.typeGuessed ? { typeGuessedFromInvoice: true } : {}),
    ...(o.ownProduct ? { ownProduct: true } : {}),
    description: (o.description || '').slice(0, 120),
    status: o.status,
    countsInTotals: countsThisYear(o, year),
    ...(o.excluded ? { excluded: o.identifyStatus || 'personal' } : {}),
    ...(o.breakdownMissing ? { invoiceHasOnlyATotal: true } : {}),
    amounts,
    figures: { income: r0(f.income), turnover: r0(f.turnover), cogs: r0(f.cogs), profit: r0(f.profit), etimsShouldCover: r0(f.etimsShouldCover), costMissing: f.costMissing, feeMissing: f.feeMissing },
    etims: o.etimsInvoiceNo ? { issued: true, amountKsh: o.etimsAmountKsh ?? null } : { issued: false },
    ...(paperwork.length ? { paperworkFlags: paperwork } : {}),
  };
};

const summaryFor = (y: YearSummary, s: TaxSettings) => ({
  year: y.year, ordersCounted: y.orderCount,
  agentIncome: r0(y.agentIncome), shippingIncome: r0(y.shippingIncome), stockRevenue: r0(y.stockRevenue), stockCogs: r0(y.stockCogs),
  turnover: r0(y.turnover), grossTurnoverInclClientMoney: r0(y.grossTurnover),
  expensesVerified: r0(y.expensesVerified), expensesUnverified: r0(y.expensesUnverified),
  profitVerified: r0(y.profitVerified), profitIfAllAllowed: r0(y.profitIfAllAllowed),
  incomeTaxVerified: r0(y.incomeTaxVerified), incomeTaxIfAllAllowed: r0(y.incomeTaxIfAllAllowed), totTax: r0(y.totTax),
  totLine: s.totLower, turnoverLeftBeforeTotLine: r0(s.totLower - y.turnover),
  stockSalesWithNoCost: y.costMissingCount, agentOrdersWithNoFee: y.feeMissingCount,
  projectionToYearEnd: {
    daysElapsed: y.projection.daysElapsed, daysInYear: y.projection.daysInYear,
    turnover: y.projection.turnover, profitVerified: y.projection.profitVerified, profitIfAllAllowed: y.projection.profitIfAllAllowed,
    incomeTaxVerified: y.projection.incomeTaxVerified, incomeTaxIfAllAllowed: y.projection.incomeTaxIfAllAllowed, totTax: y.projection.totTax,
  },
  higherEstimate: y.higherEstimate, higherIs: y.higherIs,
  filingDeadline: y.filingDeadline, suggestedMonthlySetAside: y.suggestedMonthlySetAside, setAsideSoFar: s.setAsideSoFarKsh,
});

const compactWhatIf = (w: WhatIfResult) => ({
  deal: w.deal,
  dealFigures: { income: r0(w.figures.income), turnover: r0(w.figures.turnover), cogs: r0(w.figures.cogs), profit: r0(w.figures.profit), etimsShouldCover: r0(w.figures.etimsShouldCover) },
  yearToDate: { before: w.before, after: w.after, change: whatIfDelta(w.before, w.after) },
  projectedToYearEnd: { before: w.projectedBefore, after: w.projectedAfter, change: whatIfDelta(w.projectedBefore, w.projectedAfter), note: 'the deal is added once, not scaled up' },
  totLine: w.totLine, crossesTotLine: w.crossesTotLine,
});

export interface AdvisorInput {
  question: string;
  orders: TaxOrder[];
  expenses: TaxExpense[];
  settings: TaxSettings;
  summary: YearSummary;
  health: HealthFlag[];
  year: number;
  today: string;
  /** The order the question is about, if he asked from one. */
  focusKey?: string | null;
  whatIf?: WhatIfResult | null;
}

/** Everything sent with one question. Plain JSON; nothing personal it doesn't need. */
export const buildAdvisorContext = (a: AdvisorInput) => {
  const { question, orders, expenses, settings: s, year, today } = a;
  const rel = relevantOrders(question, orders, year, today, a.focusKey);
  const relKeys = new Set(rel.map(r => r.order.key));
  const month = questionMonth(question, year, today);
  const byKey = new Map(orders.map(o => [o.key, o]));
  const refName = (ref: HealthRef) => ref.kind === 'order' ? orderRef(byKey.get(ref.key) || ({ key: ref.key } as TaxOrder)) : null;

  // Paperwork flags per relevant order, and each flag's count (+ items for the month asked about).
  const perOrder = new Map<string, string[]>();
  const flags = a.health.map(f => {
    const inMonth: { what: string; detail: string }[] = [];
    for (const it of f.items) {
      if (it.ref.kind === 'order' && relKeys.has(it.ref.key)) {
        perOrder.set(it.ref.key, [...(perOrder.get(it.ref.key) || []), `${f.title}: ${it.detail}`]);
      }
      if (month && inMonth.length < 40) {
        const o = it.ref.kind === 'order' ? byKey.get(it.ref.key) : undefined;
        const e = it.ref.kind === 'expense' ? expenses.find(x => x.id === (it.ref as { id: string }).id) : undefined;
        if (o?.date.startsWith(month)) inMonth.push({ what: refName(it.ref) || '', detail: it.detail });
        else if (e?.date.startsWith(month)) inMonth.push({ what: `expense ${e.date} ${(e.description || e.category).slice(0, 50)}`, detail: it.detail });
      }
    }
    return {
      title: f.title, severity: f.severity, count: f.items.length,
      ...(f.pending ? { waitingOn: f.pending } : {}),
      ...(month ? { [`itemsIn_${month}`]: inMonth } : {}),
    };
  });

  const yearExpenses = expenses.filter(e => isOverhead(e) && e.date.startsWith(`${year}-`));
  const byCategory: Record<string, { verified: number; unverified: number }> = {};
  for (const e of yearExpenses) {
    const c = (byCategory[e.category] ||= { verified: 0, unverified: 0 });
    if (expenseVerified(e)) c.verified += e.amountKsh; else c.unverified += e.amountKsh;
  }

  return {
    today,
    yearOnScreen: year,
    settings: {
      incomeTaxBands: s.bands, personalRelief: s.personalRelief,
      turnoverTax: { rate: s.totRate, appliesAbove: s.totLower, upTo: s.totUpper },
      treatClientMoneyAsPassThrough: s.treatDisbursementsAsPassThrough,
      usdToKsh: s.usdKshRate, rmbToKsh: s.rmbKshRate,
      airRateUsdPerKg: s.airRateUsdPerKg, seaRateKshPerCbm: s.seaRateKshPerCbm,
      etimsStartDate: s.etimsStartDate,
      // The PIN itself is never sent — only whether it's been set.
      ownerKraPinSet: !!ownerPin(s),
    },
    yearToDate: summaryFor(a.summary, s),
    recordsHealth: flags,
    salesStillToIdentify: orders.filter(o => needsIdentifying(o, year)).length,
    expensesByCategory: byCategory,
    ...(month ? {
      monthAskedAbout: month,
      expensesThatMonth: yearExpenses.filter(e => e.date.startsWith(month)).slice(0, 40).map(e => ({
        date: e.date, category: e.category, amountKsh: e.amountKsh, verified: expenseVerified(e), what: (e.description || '').slice(0, 60),
      })),
    } : {}),
    relevantOrders: rel.map(r => compactOrder(r.order, s, year, r.byName, perOrder.get(r.order.key) || [])),
    ...(a.whatIf ? { whatIf: compactWhatIf(a.whatIf) } : {}),
  };
};

export type AdvisorContext = ReturnType<typeof buildAdvisorContext>;
