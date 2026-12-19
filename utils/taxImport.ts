import type { TaxOrder, TaxOrderRow, TaxOrderType, MoneyChannel, ExpenseCategory } from './taxEngine';
import { orderFigures } from './taxEngine';

/**
 * Getting existing records into the tax tracker (build spec §6): his 2026
 * invoice sheet, M-Pesa / Till statements and I&M bank statements.
 *
 * Pure: takes the rows a spreadsheet library has already read (arrays of
 * cells), returns what would be saved plus every row it skipped and why.
 * Nothing is saved from here — the Tax tab shows a preview first.
 * scripts/verify/test-tax-import.mjs checks it.
 */

export type Cell = string | number | boolean | null | undefined;
export type Grid = Cell[][];

// ---------------------------------------------------------------------------
// Reading cells
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const monthOf = (w: string): number => MONTHS[w.slice(0, 4).toLowerCase()] ?? MONTHS[w.slice(0, 3).toLowerCase()] ?? 0;
const pad = (x: number) => String(x).padStart(2, '0');
const valid = (y: number, m: number, d: number): string | null => {
  if (y < 100) y += 2000;
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
};

/**
 * A date from a statement cell, as YYYY-MM-DD. Kenyan statements write the
 * day first (14/03/2026); a date that only makes sense month-first
 * (03/14/2026) is read that way. Excel date numbers are understood too.
 */
export const parseDate = (v: Cell): string | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') {
    if (v < 30000 || v > 80000) return null; // not an Excel date (1982–2119)
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86_400_000);
    return valid(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})\b/);
  if (m) {
    const a = +m[1], b = +m[2], y = +m[3];
    return b > 12 && a <= 12 ? valid(y, a, b) : valid(y, b, a);
  }
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[-/ ,]+([A-Za-z]{3,9})[-/ ,]+(\d{2,4})\b/);
  if (m && monthOf(m[2])) return valid(+m[3], monthOf(m[2]), +m[1]);
  m = s.match(/^([A-Za-z]{3,9})[ .]+(\d{1,2}),?[ ]+(\d{4})\b/);
  if (m && monthOf(m[1])) return valid(+m[3], monthOf(m[1]), +m[2]);
  return null;
};

/** "1,234.50", "(1,234.50)", "KES 1,234", "-1234", "1234.00 DR" → numbers. Blank → null. */
export const parseAmount = (v: Cell): number | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v).trim();
  if (!s || s === '-') return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/\bDR\b/i.test(s)) neg = true;
  s = s.replace(/\b(KES|KSH|KSHS|USD|CR|DR)\b/gi, '').replace(/[,\s]/g, '');
  if (s.endsWith('-')) { neg = true; s = s.slice(0, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return neg ? -n : n;
};

const text = (v: Cell) => (v == null ? '' : String(v).trim());

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

export type StatementField = 'date' | 'description' | 'reference' | 'moneyIn' | 'moneyOut' | 'amount' | 'balance' | 'status';
export type SheetField = 'date' | 'invoiceNo' | 'client' | 'description' | 'received' | 'cost' | 'fee' | 'type' | 'reference';
export type Mapping<F extends string> = Partial<Record<F, number>>;

export const STATEMENT_FIELDS: { key: StatementField; label: string; hint: string }[] = [
  { key: 'date', label: 'Date', hint: 'Completion time / transaction date' },
  { key: 'description', label: 'Details', hint: 'Details / narrative / description' },
  { key: 'reference', label: 'Reference', hint: 'M-Pesa receipt no. / bank reference' },
  { key: 'moneyIn', label: 'Money in', hint: 'Paid in / credit' },
  { key: 'moneyOut', label: 'Money out', hint: 'Withdrawn / debit' },
  { key: 'amount', label: 'Amount (one column, minus = out)', hint: 'Only if there is no in/out pair' },
  { key: 'balance', label: 'Balance', hint: 'Optional — helps tell apart two identical lines' },
  { key: 'status', label: 'Status', hint: 'M-Pesa: only "Completed" lines are kept' },
];

export const SHEET_FIELDS: { key: SheetField; label: string; hint: string }[] = [
  { key: 'date', label: 'Date', hint: 'Invoice date' },
  { key: 'invoiceNo', label: 'Invoice no.', hint: 'Optional — used to spot invoices already in the dashboard' },
  { key: 'client', label: 'Client', hint: '' },
  { key: 'description', label: 'Item', hint: 'What was bought' },
  { key: 'received', label: 'Amount received', hint: 'What the client paid in total' },
  { key: 'cost', label: 'Cost', hint: 'Buying price + shipping you paid out' },
  { key: 'fee', label: 'Your fee / profit', hint: 'Optional — if the sheet has its own column' },
  { key: 'type', label: 'Type', hint: 'Optional — words like agent / stock / shipping' },
  { key: 'reference', label: 'Payment code', hint: 'Optional — M-Pesa / bank code: proof the client paid' },
];

const STATEMENT_GUESS: [StatementField, RegExp][] = [
  ['date', /completion time|transaction date|trans\.? date|posting date|^date$|date/i],
  ['description', /details|narrative|description|particulars|remarks/i],
  ['reference', /receipt|reference|ref\.?\b|transaction id|cheque/i],
  ['moneyIn', /paid in|credit|deposit|money in|amount in/i],
  ['moneyOut', /withdrawn|withdrawal|debit|money out|amount out/i],
  ['balance', /balance/i],
  ['status', /status/i],
  ['amount', /^amount$|transaction amount|^amount \(/i],
];

const SHEET_GUESS: [SheetField, RegExp][] = [
  ['date', /date/i],
  ['invoiceNo', /invoice|inv\.?\s*no/i],
  ['reference', /m-?pesa|payment (code|ref)|transaction (code|id)|^code$|^ref(erence)?$|receipt/i],
  ['client', /client|customer|name/i],
  ['cost', /cost|buying|purchase|supplier/i],
  ['fee', /fee|profit|margin|commission/i],
  ['received', /received|paid|total|amount|sale|price/i],
  ['description', /item|product|description|goods|details/i],
  ['type', /^type$|category|kind/i],
];

const guess = <F extends string>(header: Cell[], rules: [F, RegExp][]): Mapping<F> => {
  const out: Mapping<F> = {};
  const used = new Set<number>();
  for (const [field, re] of rules) {
    const i = header.findIndex((h, j) => !used.has(j) && re.test(text(h)));
    if (i >= 0) { out[field] = i; used.add(i); }
  }
  return out;
};

export const guessStatementMapping = (header: Cell[]) => {
  const m = guess(header, STATEMENT_GUESS);
  // A proper in/out pair beats a single amount column.
  if (m.moneyIn != null || m.moneyOut != null) delete m.amount;
  return m;
};
export const guessSheetMapping = (header: Cell[]) => guess(header, SHEET_GUESS);

/**
 * Statements open with an account summary before the real table. The header
 * row is the first one in which several cells look like column names.
 */
export const findHeaderRow = (grid: Grid, kind: 'statement' | 'sheet'): number => {
  const rules = kind === 'statement' ? STATEMENT_GUESS : SHEET_GUESS;
  let best = 0, bestScore = 0;
  for (let r = 0; r < Math.min(grid.length, 40); r++) {
    const row = grid[r] || [];
    const score = row.filter(c => typeof c === 'string' && c.length < 40 && rules.some(([, re]) => re.test(c))).length;
    if (score > bestScore) { best = r; bestScore = score; }
  }
  return bestScore >= 2 ? best : 0;
};

// ---------------------------------------------------------------------------
// Statements → transactions
// ---------------------------------------------------------------------------

export type TxnTag = 'business_income' | 'business_expense' | 'client_disbursement' | 'personal' | 'owner_pay' | 'refund';

export interface TaxTransaction {
  id: string;
  date: string;
  /** Always positive; `direction` says which way it went. */
  amountKsh: number;
  direction: 'in' | 'out';
  channel: MoneyChannel;
  description: string;
  reference?: string | null;
  /** null = not tagged yet. */
  tag: TxnTag | null;
  orderKey?: string | null;
  /** How the order link was made: by him, or matched on the M-Pesa code. */
  matchMethod?: 'reference' | 'amount' | 'manual' | null;
  /** In the statement's own currency, when that wasn't shillings. */
  originalAmount?: number | null;
  currency?: string | null;
  importId?: string | null;
  fingerprint: string;
}

export interface Skipped { row: number; reason: string }

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The same line imported twice must land once. An M-Pesa receipt number is
 * unique on its own; a bank line without one is told apart by date, amount,
 * direction, details and the running balance.
 */
export const fingerprintTxn = (t: { date: string; amountKsh: number; direction: string; description: string; reference?: string | null; balance?: number | null }) =>
  t.reference
    ? `ref|${t.reference.toUpperCase()}|${t.direction}`
    : `row|${t.date}|${t.amountKsh.toFixed(2)}|${t.direction}|${norm(t.description).slice(0, 80)}|${t.balance ?? ''}`;

export const rowsToTransactions = (
  grid: Grid, headerRow: number, map: Mapping<StatementField>, channel: MoneyChannel, fx = 1,
): { txns: Omit<TaxTransaction, 'id'>[]; skipped: Skipped[] } => {
  const txns: Omit<TaxTransaction, 'id'>[] = [];
  const skipped: Skipped[] = [];
  const seen = new Set<string>();
  const cell = (row: Cell[], f: StatementField) => (map[f] == null ? undefined : row[map[f] as number]);
  for (let r = headerRow + 1; r < grid.length; r++) {
    const row = grid[r] || [];
    if (row.every(c => text(c) === '')) continue;
    const date = parseDate(cell(row, 'date'));
    if (!date) { skipped.push({ row: r + 1, reason: 'no date' }); continue; }
    const status = text(cell(row, 'status'));
    if (status && !/complete|success/i.test(status)) { skipped.push({ row: r + 1, reason: `status "${status}"` }); continue; }
    let amount: number | null = null;
    let direction: 'in' | 'out' = 'in';
    const inn = parseAmount(cell(row, 'moneyIn'));
    const out = parseAmount(cell(row, 'moneyOut'));
    if (inn && Math.abs(inn) > 0) { amount = Math.abs(inn); direction = 'in'; }
    else if (out && Math.abs(out) > 0) { amount = Math.abs(out); direction = 'out'; }
    else {
      const a = parseAmount(cell(row, 'amount'));
      if (a) { amount = Math.abs(a); direction = a < 0 ? 'out' : 'in'; }
    }
    if (!amount) { skipped.push({ row: r + 1, reason: 'no amount' }); continue; }
    const description = text(cell(row, 'description'));
    const reference = text(cell(row, 'reference')) || null;
    const balance = parseAmount(cell(row, 'balance'));
    const amountKsh = Math.round(amount * fx * 100) / 100;
    const fingerprint = fingerprintTxn({ date, amountKsh: amount, direction, description, reference, balance });
    if (seen.has(fingerprint)) { skipped.push({ row: r + 1, reason: 'same line twice in this file' }); continue; }
    seen.add(fingerprint);
    txns.push({
      date, amountKsh, direction, channel, description, reference, tag: null, orderKey: null, matchMethod: null,
      originalAmount: fx !== 1 ? amount : null, currency: fx !== 1 ? 'USD' : null, fingerprint,
    });
  }
  return { txns, skipped };
};

// ---------------------------------------------------------------------------
// Matching money in to orders, and tagging at speed
// ---------------------------------------------------------------------------

const dayNo = (d: string) => Math.floor(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000);

export interface MatchSuggestion { orderKey: string; method: 'reference' | 'amount'; label: string }

/**
 * Which order a payment in is probably for.
 *
 *  - The M-Pesa code is on the invoice (he pastes it in): certain.
 *  - Otherwise the amount equals the order's total or what's been paid on it,
 *    within a week before to two months after the order: a suggestion only,
 *    and only when exactly one order fits.
 */
export const matchPayment = (
  t: Pick<TaxTransaction, 'date' | 'amountKsh' | 'direction' | 'reference'>, orders: TaxOrder[],
  s: { treatDisbursementsAsPassThrough: boolean },
): MatchSuggestion | null => {
  if (t.direction !== 'in') return null;
  const label = (o: TaxOrder) => `${o.invoiceNumber || o.date} · ${o.clientName}`;
  if (t.reference) {
    const code = t.reference.toUpperCase();
    const hit = orders.find(o => o.paymentRef && o.paymentRef.toUpperCase().includes(code));
    if (hit) return { orderKey: hit.key, method: 'reference', label: label(hit) };
  }
  const d = dayNo(t.date);
  const near = orders.filter(o => {
    if (!o.date || o.excluded || o.status === 'cancelled') return false;
    const gap = d - dayNo(o.date);
    if (gap < -7 || gap > 60) return false;
    const total = orderFigures(o, s).grossTurnover;
    return Math.abs(total - t.amountKsh) <= 1 || (!!o.amountPaidKsh && Math.abs(o.amountPaidKsh - t.amountKsh) <= 1);
  });
  return near.length === 1 ? { orderKey: near[0].key, method: 'amount', label: label(near[0]) } : null;
};

/** Who the money went to or came from, without the codes and numbers: "SAFARICOM DATA BUNDLES", not "…QK72H…". */
export const counterparty = (description: string): string =>
  norm(description)
    .replace(/\b[a-z0-9]*\d[a-z0-9]*\b/g, ' ')   // anything containing a digit: codes, phone numbers, amounts
    .replace(/[^a-z& ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Lines that look like the same payee — offered for tagging in one go. */
export const similarUntagged = (t: TaxTransaction, all: TaxTransaction[]): TaxTransaction[] => {
  const key = counterparty(t.description);
  if (key.length < 4) return [];
  return all.filter(x => x.id !== t.id && !x.tag && x.direction === t.direction && x.channel === t.channel
    && counterparty(x.description) === key);
};

/** A first guess at what a business payment out was for. He can change it. */
export const guessExpenseCategory = (description: string): ExpenseCategory => {
  const d = description.toLowerCase();
  if (/charge|fee|commission|excise|ledger/.test(d)) return 'bank_mpesa_charges';
  if (/airtime|bundle|data|safaricom|airtel|internet|zuku|faiba/.test(d)) return 'internet_airtime';
  if (/uber|bolt|little cab|fuel|shell|total ?energies|rubis|matatu|parking/.test(d)) return 'transport';
  if (/rent|landlord/.test(d)) return 'shop_rent';
  if (/facebook|meta|google|tiktok|instagram|ads/.test(d)) return 'marketing';
  if (/g4s|wells fargo|courier|fargo|sendy|delivery/.test(d)) return 'local_delivery';
  if (/1688|alibaba|alipay|taobao|aliexpress/.test(d)) return 'goods_import';
  return 'other';
};

export const TXN_TAGS: Record<'in' | 'out', { tag: TxnTag; label: string }[]> = {
  in: [
    { tag: 'business_income', label: 'Business' },
    { tag: 'client_disbursement', label: 'Client money' },
    { tag: 'personal', label: 'Personal' },
    { tag: 'owner_pay', label: 'My own money' },
    { tag: 'refund', label: 'Refund' },
  ],
  out: [
    { tag: 'business_expense', label: 'Business cost' },
    { tag: 'client_disbursement', label: 'Client money' },
    { tag: 'personal', label: 'Personal' },
    { tag: 'owner_pay', label: "Owner's pay" },
    { tag: 'refund', label: 'Refund' },
  ],
};

// ---------------------------------------------------------------------------
// Money channels (spec §5.4)
// ---------------------------------------------------------------------------

export interface ChannelMonth {
  businessIn: number; clientIn: number; businessOut: number; clientOut: number;
  personal: number; ownerPay: number; refund: number; untagged: number; count: number;
}
const emptyMonth = (): ChannelMonth => ({ businessIn: 0, clientIn: 0, businessOut: 0, clientOut: 0, personal: 0, ownerPay: 0, refund: 0, untagged: 0, count: 0 });

/** Twelve months per channel, each split by what the money was. */
export const channelMonths = (txns: TaxTransaction[], year: number): Map<MoneyChannel, ChannelMonth[]> => {
  const out = new Map<MoneyChannel, ChannelMonth[]>();
  for (const t of txns) {
    if (!t.date.startsWith(`${year}-`)) continue;
    if (!out.has(t.channel)) out.set(t.channel, Array.from({ length: 12 }, emptyMonth));
    const m = out.get(t.channel)![+t.date.slice(5, 7) - 1];
    m.count++;
    const a = t.amountKsh;
    if (!t.tag) m.untagged += a;
    else if (t.tag === 'business_income') m.businessIn += a;
    else if (t.tag === 'business_expense') m.businessOut += a;
    else if (t.tag === 'client_disbursement') { if (t.direction === 'in') m.clientIn += a; else m.clientOut += a; }
    else if (t.tag === 'personal') m.personal += a;
    else if (t.tag === 'owner_pay') m.ownerPay += a;
    else m.refund += a;
  }
  return out;
};

// ---------------------------------------------------------------------------
// The 2026 invoice sheet → orders
// ---------------------------------------------------------------------------

export interface SheetRowPreview {
  row: number;
  order: Omit<TaxOrderRow, 'id'> & { importFingerprint: string };
  invoiceNo: string;
  costMissing: boolean;
  /** Already in the dashboard, complete — skipped unless he says otherwise. */
  duplicateOf?: string;
  /**
   * Already in the dashboard, but the invoice is missing what this row has —
   * the cost and fee, or the payment code. Importing fills the invoice in
   * rather than adding a second order.
   */
  fill?: SheetFill;
}

/** How sure the match to a dashboard invoice is. Low ones wait for his tick. */
export type MatchConfidence = 'high' | 'medium' | 'low';

export interface SheetFill {
  /** The dashboard order being filled in ('inv:…'). */
  orderKey: string;
  invoiceId: string;
  invoiceNumber: string;
  /** His existing tax row for that invoice, if any (it is updated, not replaced). */
  rowId?: string;
  patch: Partial<TaxOrderRow>;
  confidence: MatchConfidence;
  /** In words: "invoice no. matches", "same date, amount and client"… */
  matchedOn: string;
  /** What gets filled: "cost & fee", "payment code". */
  fills: string[];
}

/** The figures a sheet row gives, laid out for an order of this type. */
const figuresFor = (type: TaxOrderType, received: number, cost: number | null, fee: number | null): Partial<TaxOrderRow> | null => {
  const hasCost = cost != null && cost > 0, hasFee = fee != null && fee > 0;
  if (type === 'STOCK') return hasCost ? { unitLandedCostKsh: cost } : null;
  if (type === 'SHIPPING_ONLY') return hasCost ? { clientChargeKsh: received, agentChargeKsh: cost }
    : hasFee ? { clientChargeKsh: received, agentChargeKsh: received - (fee as number) } : null;
  // The sheet's cost is all-in (goods + shipping), so shipping is not counted twice.
  if (hasFee) return { serviceFeeKsh: fee, itemCostKsh: Math.max(0, received - (fee as number)), passthroughShippingKsh: 0 };
  if (hasCost) return { itemCostKsh: Math.min(cost as number, received), serviceFeeKsh: Math.max(0, received - (cost as number)), passthroughShippingKsh: 0 };
  return null;
};

const typeFrom = (v: string, fallback: TaxOrderType): TaxOrderType =>
  /ship/i.test(v) ? 'SHIPPING_ONLY' : /stock|shop|own/i.test(v) ? 'STOCK' : /agent|sourc|import|order/i.test(v) ? 'AGENT' : fallback;

const normInv = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const PASS = { treatDisbursementsAsPassThrough: true };

/**
 * Each row of his own invoice sheet becomes an order. Where a cost is
 * recorded, an agent order's fee is what was received minus that cost (or
 * the sheet's own fee column). Where no cost is recorded, the order is kept
 * with the amount received and marked — Records health lists it, and until a
 * cost is filled in the whole amount counts as income.
 */
export const rowsToSheetOrders = (
  grid: Grid, headerRow: number, map: Mapping<SheetField>, defaultType: TaxOrderType, existing: TaxOrder[], fileName: string,
): { rows: SheetRowPreview[]; skipped: Skipped[] } => {
  const rows: SheetRowPreview[] = [];
  const skipped: Skipped[] = [];
  const cell = (row: Cell[], f: SheetField) => (map[f] == null ? undefined : row[map[f] as number]);
  const byInvoice = new Map(existing.filter(o => o.invoiceNumber).map(o => [normInv(o.invoiceNumber!), o]));
  const used = new Set<string>();
  for (let r = headerRow + 1; r < grid.length; r++) {
    const row = grid[r] || [];
    if (row.every(c => text(c) === '')) continue;
    const date = parseDate(cell(row, 'date'));
    const received = parseAmount(cell(row, 'received'));
    if (!date) { skipped.push({ row: r + 1, reason: 'no date (a total or note line?)' }); continue; }
    if (!received || received <= 0) { skipped.push({ row: r + 1, reason: 'no amount received' }); continue; }
    const cost = parseAmount(cell(row, 'cost'));
    const fee = parseAmount(cell(row, 'fee'));
    const invoiceNo = text(cell(row, 'invoiceNo'));
    const client = text(cell(row, 'client'));
    const item = text(cell(row, 'description'));
    const type = typeFrom(text(cell(row, 'type')), defaultType);
    const hasCost = cost != null && cost > 0;
    const hasFee = fee != null && fee > 0;

    const order: SheetRowPreview['order'] = {
      date, clientName: client || null, type, status: 'paid_in_full',
      description: [invoiceNo, item].filter(Boolean).join(' · ') || null,
      notes: `Imported from ${fileName}, row ${r + 1}`,
      importFingerprint: `sheet|${normInv(invoiceNo)}|${date}|${received}|${norm(client)}`,
    };
    let costMissing = false;
    if (type === 'STOCK') {
      Object.assign(order, { salePriceKsh: received, qty: 1, unitLandedCostKsh: hasCost ? cost : null });
      costMissing = !hasCost;
    } else if (type === 'SHIPPING_ONLY') {
      if (hasCost) Object.assign(order, { clientChargeKsh: received, agentChargeKsh: cost });
      else if (hasFee) Object.assign(order, { clientChargeKsh: received, agentChargeKsh: received - (fee as number) });
      else { Object.assign(order, { clientChargeKsh: received, agentChargeKsh: 0 }); costMissing = true; }
    } else if (hasFee) {
      Object.assign(order, { serviceFeeKsh: fee, itemCostKsh: Math.max(0, received - (fee as number)) });
    } else if (hasCost) {
      Object.assign(order, { itemCostKsh: Math.min(cost as number, received), serviceFeeKsh: Math.max(0, received - (cost as number)) });
    } else {
      Object.assign(order, { receivedKsh: received });
      costMissing = true;
    }

    const reference = text(cell(row, 'reference'));
    if (reference) order.paymentRef = reference;

    // Already in the dashboard? Same invoice number (sure), or same day-ish and
    // amount — with the same client (fairly sure) or no client on the sheet (check it).
    let dup: TaxOrder | undefined = invoiceNo ? byInvoice.get(normInv(invoiceNo)) : undefined;
    let confidence: MatchConfidence = 'high';
    let matchedOn = 'invoice number matches';
    if (!dup) {
      // The closest date wins, and an invoice already matched by an earlier row is not matched again.
      dup = existing.filter(o => o.source === 'invoice' && !used.has(o.key)
        && Math.abs(dayNo(o.date) - dayNo(date)) <= 3
        && Math.abs(orderFigures(o, PASS).grossTurnover - received) <= 1
        && (!client || norm(o.clientName).split(' ')[0] === norm(client).split(' ')[0]))
        .sort((a, b) => Math.abs(dayNo(a.date) - dayNo(date)) - Math.abs(dayNo(b.date) - dayNo(date)))[0];
      confidence = client ? 'medium' : 'low';
      matchedOn = client ? 'same date, amount and client' : 'same date and amount — no client name to check';
    }
    if (dup) used.add(dup.key);
    let fill: SheetFill | undefined;
    if (dup && dup.invoiceId) {
      const f = orderFigures(dup, PASS);
      const typeCol = text(cell(row, 'type'));
      const figs = (f.costMissing || f.feeMissing) ? figuresFor(typeCol ? type : dup.type, received, cost, fee) : null;
      const needsRef = !dup.paymentRef && !!reference;
      if (figs || needsRef) {
        fill = {
          orderKey: dup.key, invoiceId: dup.invoiceId, invoiceNumber: dup.invoiceNumber || dup.key, rowId: dup.rowId,
          patch: { ...(figs || {}), ...(typeCol && type !== dup.type ? { type } : {}), ...(needsRef ? { paymentRef: reference } : {}) },
          confidence, matchedOn,
          fills: [...(figs ? [type === 'STOCK' ? 'buying price' : 'cost & fee'] : []), ...(needsRef ? ['payment code'] : [])],
        };
      }
    }
    rows.push({ row: r + 1, order, invoiceNo, costMissing, fill, duplicateOf: dup && !fill ? (dup.invoiceNumber || dup.key) : undefined });
  }
  return { rows, skipped };
};
