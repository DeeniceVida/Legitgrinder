// Phase 5 — what goes to the accountant (spec §8, Phase 5).
//
// One month for the monthly hand-over, or the whole year as the June filing
// pack: income schedule, expense schedule, eTIMS list, plus what was left out
// and why, what is still wrong, and the questions §9 says to ask. Pure: it only
// shapes rows. utils/taxExportFiles.ts turns them into Excel / CSV / PDF on his
// own computer — nothing is uploaded or written into the repo.
//
// Every figure comes from the same engine as the Tax tab (orderFigures,
// summariseYear), so the pack and the screen cannot disagree.

import {
  TaxExpense, TaxOrder, TaxOrderType, TaxSettings, countsThisYear, expenseVerified, incomeTax, isOverhead,
  orderFigures, ownerPin, statusCounts, summariseYear, turnoverTax,
} from './taxEngine';
import { DOCUMENT_LABEL, HealthFlag, TaxDocument } from './taxHealth';

export interface ExportPeriod {
  year: number;
  /** 1–12 for one month; null/undefined for the whole year. */
  month?: number | null;
}

export type Cell = string | number;
export type Row = Record<string, Cell>;

export interface ExportPack {
  title: string;
  periodLabel: string;
  /** e.g. LegitGrinder-tax-2026-12 / LegitGrinder-tax-pack-2026 */
  fileStem: string;
  isYear: boolean;
  /** [label, value] lines for the cover sheet. A '' label is a section heading in value. */
  summary: [string, Cell][];
  income: Row[];
  expenses: Row[];
  etims: Row[];
  notCounted: Row[];
  toCheck: Row[];
  questions: string[];
  disclaimer: string;
  /** Numbers the tests and the screen check against. */
  totals: {
    orders: number; income: number; turnover: number; grossReceived: number; cogs: number;
    overheadsVerified: number; overheadsAtRisk: number; profitVerified: number; profitIfAllAllowed: number;
    etimsIssued: number; etimsMissing: number; etimsProblems: number; toCheck: number;
  };
}

export const DISCLAIMER = 'Estimates only — not tax advice. Confirm with an accountant/KRA before filing.';

/** Spec §9, asked every time until he has the answers. */
export const ACCOUNTANT_QUESTIONS = [
  'Is AGENT income correctly limited to my fees (the goods and shipping money excluded) given how my invoices are written? This decides the "pass-through" setting used in this pack.',
  'Does Turnover Tax (TOT) apply to my income for this year? I am registered only for Resident Individual income tax.',
  'Can my shipping agent declare imports under my KRA PIN and/or issue eTIMS invoices with my PIN for freight and clearing?',
  'How should sales made before I registered for eTIMS be treated? They are still taxable income; the records are my invoices, till and bank statements.',
];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const TYPE_LABEL: Record<TaxOrderType, string> = { AGENT: 'Agent (fee)', STOCK: 'Own stock', SHIPPING_ONLY: 'Shipping only' };
const STATUS_LABEL: Record<string, string> = {
  quoted: 'Quoted', deposit_paid: 'Deposit paid', paid_in_full: 'Paid in full', in_transit: 'In transit',
  delivered: 'Delivered', cancelled: 'Cancelled',
};
const CATEGORY_LABEL: Record<string, string> = {
  goods_import: 'Goods / import', freight_clearance: 'Freight & clearing', agent_fee: 'Agent fee',
  local_delivery: 'Local delivery', packaging: 'Packaging', shop_rent: 'Shop rent', transport: 'Transport',
  internet_airtime: 'Internet & airtime', bank_mpesa_charges: 'Bank / M-Pesa charges', marketing: 'Marketing', other: 'Other',
};
const CHANNEL_LABEL: Record<string, string> = {
  till: 'Till', bank_kes: 'Bank KES', bank_usd: 'Bank USD', card: 'Card', mpesa_personal: 'Personal M-Pesa', cash: 'Cash',
};

const r0 = (n: number) => Math.round(Number(n) || 0);
const money = (n: number) => `KES ${r0(n).toLocaleString('en-US')}`;
/** Invoice number, else a manual order's date plus a short code — two manual orders on one day stay apart. */
const refOf = (o: TaxOrder) => o.invoiceNumber
  || (o.source === 'manual' ? `Manual ${o.date} #${o.key.replace(/^man:/, '').replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase()}` : o.key);

const pad = (m: number) => String(m).padStart(2, '0');
export const periodPrefix = (p: ExportPeriod) => (p.month ? `${p.year}-${pad(p.month)}` : `${p.year}-`);
export const periodLabel = (p: ExportPeriod) => (p.month ? `${MONTHS[p.month - 1]} ${p.year}` : `Year ${p.year} (1 Jan – 31 Dec)`);
const periodEnd = (p: ExportPeriod) => {
  if (!p.month) return `${p.year}-12-31`;
  const last = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
  return `${p.year}-${pad(p.month)}-${pad(last)}`;
};
const inPeriod = (date: string | undefined | null, p: ExportPeriod) => !!date && date.startsWith(periodPrefix(p));

/** Why an order in the period is not in the totals. null = it counts. */
const whyNotCounted = (o: TaxOrder, year: number): string | null => {
  if (countsThisYear(o, year)) return null;
  if (o.excluded) {
    return o.identifyStatus === 'refund' ? 'Refund — money given back'
      : o.identifyStatus === 'linked' ? 'Same sale as another order (counted there)'
        : 'Personal money, not a sale';
  }
  if (o.status === 'cancelled') return 'Cancelled';
  if (!statusCounts(o.status)) return 'Quote only — no money received yet';
  return 'Outside the period';
};

/** Problems the records-health panel raised, keyed by order and by expense. */
const problemsBy = (health: HealthFlag[]) => {
  const orders = new Map<string, string[]>();
  const expenses = new Map<string, string[]>();
  for (const f of health) {
    if (f.pending) continue;
    for (const it of f.items) {
      const line = `${f.title}${it.detail ? `: ${it.detail}` : ''}`;
      if (it.ref.kind === 'order') orders.set(it.ref.key, [...(orders.get(it.ref.key) || []), line]);
      if (it.ref.kind === 'expense') expenses.set(it.ref.id, [...(expenses.get(it.ref.id) || []), line]);
    }
  }
  return { orders, expenses };
};

const papersFor = (docs: TaxDocument[], match: (d: TaxDocument) => boolean) =>
  [...new Set(docs.filter(match).map(d => DOCUMENT_LABEL[d.kind] || d.kind))].join('; ');

export interface ExportInput {
  orders: TaxOrder[];
  expenses: TaxExpense[];
  docs: TaxDocument[];
  /** recordsHealth(...) for the period's year — the same flags the Tax tab shows. */
  health: HealthFlag[];
  settings: TaxSettings;
  period: ExportPeriod;
  /** YYYY-MM-DD, Nairobi. */
  today: string;
  /** Demo page: every file is stamped as made-up data. */
  demo?: boolean;
}

export const buildExportPack = (a: ExportInput): ExportPack => {
  const { orders, expenses, docs, health, settings: s, period: p, today } = a;
  const year = p.year;
  const isYear = !p.month;
  const probs = problemsBy(health);
  const inP = orders.filter(o => inPeriod(o.date, p));
  const counted = inP.filter(o => countsThisYear(o, year)).sort((x, y) => x.date.localeCompare(y.date) || refOf(x).localeCompare(refOf(y)));

  // --- income schedule -------------------------------------------------------
  const t = { income: 0, turnover: 0, gross: 0, cogs: 0, profit: 0 };
  const income: Row[] = counted.map(o => {
    const f = orderFigures(o, s);
    t.income += f.income; t.turnover += f.turnover; t.gross += f.grossTurnover; t.cogs += f.cogs; t.profit += f.profit;
    const passedThrough = o.type === 'AGENT' ? r0(o.itemCostKsh) + r0(o.passthroughShippingKsh)
      : o.type === 'SHIPPING_ONLY' ? r0(o.agentChargeKsh) : 0;
    return {
      'Date': o.date,
      'Invoice / ref': refOf(o),
      'Client': o.clientName || '',
      'Client KRA PIN': o.clientKraPin || '',
      'Type': TYPE_LABEL[o.type] + (o.typeGuessed ? ' (guessed)' : ''),
      'What was sold': (o.description || '').slice(0, 200),
      'Status': STATUS_LABEL[o.status] || o.status,
      'Received from client (KES)': r0(f.grossTurnover),
      'Passed through (KES)': passedThrough,
      'Income (KES)': r0(f.income),
      'Turnover (KES)': r0(f.turnover),
      'Cost of goods (KES)': r0(f.cogs),
      'Gross profit (KES)': r0(f.profit),
      'eTIMS invoice no.': o.etimsInvoiceNo || '',
      'eTIMS amount (KES)': o.etimsAmountKsh != null ? r0(o.etimsAmountKsh) : '',
      'Payment ref': o.paymentRef || '',
      'Papers on file': papersFor(docs, d => d.orderKey === o.key),
      'Notes': [
        f.costMissing ? 'Cost not recorded — profit overstated' : '',
        f.feeMissing ? 'No fee recorded' : '',
        o.convertedFrom ? `Converted from ${o.convertedFrom}` : '',
        ...(probs.orders.get(o.key) || []),
      ].filter(Boolean).join(' | '),
    };
  });
  if (income.length) {
    income.push({
      'Date': 'TOTAL', 'Invoice / ref': `${income.length} orders`, 'Client': '', 'Client KRA PIN': '', 'Type': '', 'What was sold': '', 'Status': '',
      'Received from client (KES)': r0(t.gross), 'Passed through (KES)': '', 'Income (KES)': r0(t.income), 'Turnover (KES)': r0(t.turnover),
      'Cost of goods (KES)': r0(t.cogs), 'Gross profit (KES)': r0(t.profit), 'eTIMS invoice no.': '', 'eTIMS amount (KES)': '', 'Payment ref': '', 'Papers on file': '', 'Notes': '',
    });
  }

  // --- expense schedule (business only: personal spending stays private) ----
  const bizExp = expenses.filter(e => inPeriod(e.date, p) && e.tag === 'business').sort((x, y) => x.date.localeCompare(y.date));
  const byKey = new Map(orders.map(o => [o.key, o]));
  let overVer = 0, overRisk = 0;
  const expensesRows: Row[] = bizExp.map(e => {
    const ver = expenseVerified(e);
    const over = isOverhead(e);
    if (over) { if (ver) overVer += e.amountKsh; else overRisk += e.amountKsh; }
    const linked = e.orderKey ? byKey.get(e.orderKey) : undefined;
    return {
      'Date': e.date,
      'Category': CATEGORY_LABEL[e.category] || e.category,
      'Description': (e.description || '').slice(0, 200),
      'Amount (KES)': r0(e.amountKsh),
      'Paid from': CHANNEL_LABEL[e.channel] || e.channel,
      'Counts as': over ? 'Overhead (lowers profit)' : `Cost of order ${linked ? refOf(linked) : e.orderKey} (already in that order)`,
      'Proof': e.hasEtimsWithMyPin ? 'eTIMS invoice with my PIN' : e.isImportWithCustomsRecord ? 'Customs record under my PIN' : 'None — at risk',
      'Deductible if proven (KES)': over ? r0(e.amountKsh) : 0,
      'Provable now (KES)': over && ver ? r0(e.amountKsh) : 0,
      'Papers on file': papersFor(docs, d => d.expenseId === e.id),
      'Notes': (probs.expenses.get(e.id) || []).join(' | '),
    };
  });
  if (expensesRows.length) {
    expensesRows.push({
      'Date': 'TOTAL', 'Category': `${bizExp.length} costs`, 'Description': '', 'Amount (KES)': r0(bizExp.reduce((x, e) => x + e.amountKsh, 0)),
      'Paid from': '', 'Counts as': '', 'Proof': '', 'Deductible if proven (KES)': r0(overVer + overRisk), 'Provable now (KES)': r0(overVer),
      'Papers on file': '', 'Notes': '',
    });
  }
  const personalTotal = expenses.filter(e => inPeriod(e.date, p) && e.tag !== 'business').reduce((x, e) => x + e.amountKsh, 0);

  // --- eTIMS list ------------------------------------------------------------
  let etimsIssued = 0, etimsMissing = 0, etimsProblems = 0;
  const etims: Row[] = [];
  for (const o of [...inP].sort((x, y) => x.date.localeCompare(y.date))) {
    const counts = countsThisYear(o, year);
    const cancelled = o.status === 'cancelled';
    const has = !!(o.etimsInvoiceNo || '').trim();
    const due = counts && o.date >= s.etimsStartDate;
    if (!has && !due) continue;
    const f = orderFigures(o, s);
    const amt = o.etimsAmountKsh != null ? r0(o.etimsAmountKsh) : null;
    let check = 'OK';
    if (!has) { check = 'MISSING — issue it'; etimsMissing++; }
    else {
      etimsIssued++;
      if (cancelled) check = 'Order cancelled — needs a credit note';
      else if (o.type === 'AGENT' && amt != null && amt > r0(f.income) + 1 && amt >= r0(f.grossTurnover) - 1 && f.grossTurnover > f.income)
        check = 'Covers the full amount on an agent deal — should be the fee only';
      else if (amt != null && Math.abs(amt - r0(f.etimsShouldCover)) > 1) check = `Amount differs from ${money(f.etimsShouldCover)}`;
      else if (amt == null) check = 'Amount not recorded';
      if (check !== 'OK') etimsProblems++;
    }
    etims.push({
      'eTIMS invoice no.': o.etimsInvoiceNo || '',
      'Issued on': o.etimsIssuedAt || '',
      'Order date': o.date,
      'Invoice / ref': refOf(o),
      'Client': o.clientName || '',
      'Client KRA PIN': o.clientKraPin || '',
      'Type': TYPE_LABEL[o.type],
      'eTIMS amount (KES)': amt ?? '',
      'Should cover (KES)': r0(f.etimsShouldCover),
      'Check': check,
    });
  }

  // --- not counted -----------------------------------------------------------
  const notCounted: Row[] = inP.filter(o => !countsThisYear(o, year)).sort((x, y) => x.date.localeCompare(y.date)).map(o => {
    const f = orderFigures(o, s);
    return {
      'Date': o.date, 'Invoice / ref': refOf(o), 'Client': o.clientName || '', 'What': (o.description || '').slice(0, 200),
      'Amount (KES)': r0(f.grossTurnover), 'Why not counted': whyNotCounted(o, year) || '',
      'eTIMS issued?': o.etimsInvoiceNo ? `Yes — ${o.etimsInvoiceNo}` : 'No',
    };
  });

  // --- still to fix (critical + important) -----------------------------------
  const exById = new Map(expenses.map(e => [e.id, e]));
  const toCheck: Row[] = [];
  for (const f of health) {
    if (f.pending || f.severity === 'optional') continue;
    for (const it of f.items) {
      const date = it.ref.kind === 'order' ? byKey.get(it.ref.key)?.date
        : it.ref.kind === 'expense' ? exById.get(it.ref.id)?.date : undefined;
      // Month pack: only what falls in that month. Year pack: everything the panel shows.
      if (!isYear && !inPeriod(date, p)) continue;
      toCheck.push({ 'How serious': f.severity === 'critical' ? 'Critical' : 'Important', 'Problem': f.title, 'Item': it.label, 'Detail': it.detail, 'Date': date || '' });
    }
  }

  // --- the cover sheet -------------------------------------------------------
  const cut = periodEnd(p) < today ? periodEnd(p) : today;
  const ytdOrders = orders.filter(o => o.date <= cut);
  const ytdExp = expenses.filter(e => e.date <= cut);
  const y = summariseYear(ytdOrders, ytdExp, s, year, cut);
  const profitVerified = t.profit - overVer;
  const profitAll = profitVerified - overRisk;
  const pin = ownerPin(s);
  const passOn = s.treatDisbursementsAsPassThrough;

  const summary: [string, Cell][] = [
    ['Business', 'Legit Grinder Imports (sole proprietor)'],
    ['Owner KRA PIN', pin || 'Not set — add it in Tax → Settings'],
    ['Period', periodLabel(p)],
    ['Prepared on', today],
    ['Agent deals counted as', passOn ? 'Fee only — goods and shipping money passed through (to confirm, question 1)' : 'Whole amount received (pass-through OFF)'],
    ['', isYear ? 'The year' : 'This month'],
    ['Orders that count', counted.length],
    ['Received from clients', r0(t.gross)],
    ['Income — agent fees', r0(counted.filter(o => o.type === 'AGENT').reduce((x, o) => x + orderFigures(o, s).income, 0))],
    ['Income — shipping-only margin', r0(counted.filter(o => o.type === 'SHIPPING_ONLY').reduce((x, o) => x + orderFigures(o, s).income, 0))],
    ['Income — own stock sales', r0(counted.filter(o => o.type === 'STOCK').reduce((x, o) => x + orderFigures(o, s).income, 0))],
    ['Turnover', r0(t.turnover)],
    ['Cost of stock sold', r0(t.cogs)],
    ['Overheads with proof (eTIMS / customs)', r0(overVer)],
    ['Overheads without proof (at risk)', r0(overRisk)],
    ['Profit — provable costs only', r0(profitVerified)],
    ['Profit — if every cost is allowed', r0(profitAll)],
    ['Personal / owner\'s pay (not deductible, not listed)', r0(personalTotal)],
  ];
  const regime: [string, Cell][] = isYear ? [
    ['', 'Tax for the year — both ways (the accountant decides which applies)'],
    ['Income tax — provable costs only', r0(incomeTax(profitVerified, s))],
    ['Income tax — if every cost is allowed', r0(incomeTax(profitAll, s))],
    [`Turnover Tax (${(s.totRate * 100).toFixed(1)}% between ${money(s.totLower)} and ${money(s.totUpper)})`, r0(turnoverTax(t.turnover, s))],
    ['Already set aside', r0(s.setAsideSoFarKsh)],
    ['Filing deadline', `${year + 1}-06-30`],
  ] : [
    ['', `Year to date (1 Jan – ${cut})`],
    ['Turnover so far', r0(y.turnover)],
    ['Profit so far — provable costs only', r0(y.profitVerified)],
    ['Income tax on that so far', r0(y.incomeTaxVerified)],
    ['Turnover Tax on that so far', r0(y.totTax)],
    [`Turnover left before the ${money(s.totLower)} TOT line`, r0(Math.max(0, s.totLower - y.turnover))],
  ];
  const health2: [string, Cell][] = [
    ['', 'Records'],
    ['eTIMS invoices issued', etimsIssued],
    ['eTIMS invoices missing', etimsMissing],
    ['eTIMS invoices with a problem', etimsProblems],
    ['Problems still to fix (critical + important)', toCheck.length],
    ['Orders left out (quotes, cancelled, personal)', notCounted.length],
  ];
  if (a.demo) summary.unshift(['DEMO', 'Made-up figures from the demo page — not real records']);

  return {
    title: isYear ? `Tax pack ${year}` : `Monthly tax report — ${periodLabel(p)}`,
    periodLabel: periodLabel(p),
    fileStem: `${a.demo ? 'DEMO-' : ''}LegitGrinder-tax-${isYear ? `pack-${year}` : periodPrefix(p)}`,
    isYear,
    summary: [...summary, ...regime, ...health2],
    income, expenses: expensesRows, etims, notCounted, toCheck,
    questions: ACCOUNTANT_QUESTIONS,
    disclaimer: DISCLAIMER,
    totals: {
      orders: counted.length, income: r0(t.income), turnover: r0(t.turnover), grossReceived: r0(t.gross), cogs: r0(t.cogs),
      overheadsVerified: r0(overVer), overheadsAtRisk: r0(overRisk), profitVerified: r0(profitVerified), profitIfAllAllowed: r0(profitAll),
      etimsIssued, etimsMissing, etimsProblems, toCheck: toCheck.length,
    },
  };
};

/** CSV text for one schedule (UTF-8, quoted where needed) — what an accountant's software imports. */
export const toCsv = (rows: Row[]): string => {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const q = (v: Cell) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.map(q).join(','), ...rows.map(r => cols.map(c => q(r[c] ?? '')).join(','))].join('\r\n');
};

/** The months that have anything in them, newest first — for the period picker. */
export const monthsWithRecords = (orders: TaxOrder[], expenses: TaxExpense[], year: number): number[] => {
  const set = new Set<number>();
  for (const d of [...orders.map(o => o.date), ...expenses.map(e => e.date)]) {
    if (d && d.startsWith(`${year}-`)) set.add(Number(d.slice(5, 7)));
  }
  return [...set].filter(m => m >= 1 && m <= 12).sort((x, y) => y - x);
};
