import {
  TaxOrder, TaxExpense, TaxSettings, TaxOrderType, orderFigures, statusCounts, isOverhead, expenseVerified,
} from './taxEngine';
import type { TaxTransaction } from './taxImport';

/**
 * Records health — the "don't get bitten" panel (build spec §5.3).
 *
 * From 2026 KRA checks every return against eTIMS sales, withholding
 * certificates and customs import records, and only accepts costs backed by an
 * eTIMS invoice carrying his PIN. Each check below is one way a return can be
 * questioned; each lists the exact orders or expenses to fix. Pure: no
 * database, no React — scripts/verify/test-tax-health.mjs checks it.
 */

export type DocumentKind =
  'client_invoice' | 'proforma' | 'etims_invoice' | 'supplier_receipt' | 'card_or_bank_proof' |
  'agent_etims_invoice' | 'delivery_note' | 'credit_note';

export const DOCUMENT_KINDS: DocumentKind[] = [
  'client_invoice', 'proforma', 'etims_invoice', 'supplier_receipt', 'card_or_bank_proof',
  'agent_etims_invoice', 'delivery_note', 'credit_note'];

export const DOCUMENT_LABEL: Record<DocumentKind, string> = {
  client_invoice: 'Client invoice', proforma: 'Proforma', etims_invoice: 'eTIMS invoice',
  supplier_receipt: 'Supplier receipt', card_or_bank_proof: 'Card / bank proof of payment',
  agent_etims_invoice: "Agent's eTIMS invoice", delivery_note: 'Delivery note', credit_note: 'Credit note',
};

export interface TaxDocument {
  id: string;
  /** The order it belongs to ('inv:…' / 'man:…'), or null when it belongs to an expense. */
  orderKey?: string | null;
  expenseId?: string | null;
  kind: DocumentKind;
  /** Path inside the private storage bucket. Null when the paper is kept elsewhere. */
  filePath?: string | null;
  fileName?: string | null;
  /** E.g. "paper file, drawer 2" or "WhatsApp from supplier, 3 Nov". */
  note?: string | null;
  uploadedAt: string;
}

/**
 * The paperwork each kind of order should have. Each inner list is "any one of
 * these". STOCK asks only for the client invoice here: the supplier receipts
 * for his own stock belong to the purchase (an expense), not to each sale.
 */
export const REQUIRED_DOCS: Record<TaxOrderType, DocumentKind[][]> = {
  AGENT: [['client_invoice'], ['supplier_receipt'], ['card_or_bank_proof']],
  STOCK: [['client_invoice']],
  SHIPPING_ONLY: [['client_invoice'], ['agent_etims_invoice', 'supplier_receipt']],
};

export interface DocHealth { required: number; have: number; missing: string[] }

/** An invoice raised in this dashboard IS the client invoice — nothing to upload for it. */
export const docHealth = (o: TaxOrder, docs: TaxDocument[]): DocHealth => {
  const kinds = new Set(docs.filter(d => d.orderKey === o.key).map(d => d.kind));
  if (o.source === 'invoice') kinds.add('client_invoice');
  const groups = REQUIRED_DOCS[o.type];
  const missing = groups.filter(g => !g.some(k => kinds.has(k))).map(g => g.map(k => DOCUMENT_LABEL[k]).join(' or '));
  return { required: groups.length, have: groups.length - missing.length, missing };
};

export type HealthRef = { kind: 'order'; key: string } | { kind: 'expense'; id: string } | { kind: 'transaction'; id: string };
export interface HealthItem { ref: HealthRef; label: string; detail: string }
export interface HealthFlag {
  id: string;
  title: string;
  why: string;
  tone: 'bad' | 'warn';
  items: HealthItem[];
  /** Set when the check can't run yet, saying what it waits on. */
  pending?: string;
}

const money = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-12-19' → '19 Dec 2026'. */
export const fmtDay = (d: string) => { const [y, m, dd] = (d || '').split('-'); return y && m && dd ? `${+dd} ${MON[+m - 1]} ${y}` : d; };
const orderLabel = (o: TaxOrder) => `${o.invoiceNumber || fmtDay(o.date)} · ${o.clientName || 'no client name'}`;
const orderItem = (o: TaxOrder, detail: string): HealthItem => ({ ref: { kind: 'order', key: o.key }, label: orderLabel(o), detail });
const expenseItem = (e: TaxExpense, detail: string): HealthItem =>
  ({ ref: { kind: 'expense', id: e.id }, label: `${fmtDay(e.date)} · ${e.description || e.category}`, detail });

const txnItem = (t: TaxTransaction, detail: string): HealthItem =>
  ({ ref: { kind: 'transaction', id: t.id }, label: `${fmtDay(t.date)} · ${t.description || t.reference || t.channel}`, detail });
const CHANNEL_NAME: Record<string, string> = { till: 'Till', bank_kes: 'I&M KES', bank_usd: 'I&M USD', card: 'Card', mpesa_personal: 'Personal M-Pesa', cash: 'Cash' };

const IMPORT_CATEGORIES = new Set(['goods_import', 'freight_clearance']);

export const recordsHealth = (
  orders: TaxOrder[], expenses: TaxExpense[], docs: TaxDocument[], s: TaxSettings, year: number,
  txns: TaxTransaction[] = [],
): HealthFlag[] => {
  const inYear = orders.filter(o => o.date.startsWith(`${year}-`) && !o.excluded);
  const live = inYear.filter(o => statusCounts(o.status));
  const exp = expenses.filter(e => e.date.startsWith(`${year}-`));
  const hasDoc = (pred: (d: TaxDocument) => boolean) => docs.some(pred);

  const noEtims = live.filter(o => !o.etimsInvoiceNo && o.date >= s.etimsStartDate);

  const fullAmount = live.filter(o => {
    if (!o.etimsInvoiceNo || o.type === 'STOCK' || !s.treatDisbursementsAsPassThrough) return false;
    return (o.etimsAmountKsh || 0) > orderFigures(o, s).income + 1;
  });

  const missingDocs = live
    .map(o => ({ o, h: docHealth(o, docs) }))
    .filter(x => x.h.missing.length > 0);

  const importOrders = live.filter(o => o.type === 'AGENT' && !o.customsUnderMyPin
    && !hasDoc(d => d.orderKey === o.key && d.kind === 'agent_etims_invoice'));
  const importExpenses = exp.filter(e => e.tag === 'business' && IMPORT_CATEGORIES.has(e.category)
    && !e.isImportWithCustomsRecord && !e.hasEtimsWithMyPin
    && !hasDoc(d => d.expenseId === e.id && d.kind === 'agent_etims_invoice'));

  const unverified = exp.filter(e => isOverhead(e) && !expenseVerified(e));

  const cancelledNoCredit = inYear.filter(o => o.status === 'cancelled' && o.etimsInvoiceNo
    && !hasDoc(d => d.orderKey === o.key && d.kind === 'credit_note'));

  const noCostOrFee = live.filter(o => { const f = orderFigures(o, s); return f.costMissing || f.feeMissing; });

  const yearTxns = txns.filter(t => t.date.startsWith(`${year}-`));
  const untagged = yearTxns.filter(t => !t.tag);
  // Business money in that no order explains: if it was a sale, the sale is missing from the books.
  const unexplained = yearTxns.filter(t => t.direction === 'in' && t.tag === 'business_income' && !t.orderKey);

  return [
    {
      id: 'no_etims', tone: 'bad',
      title: 'Sales with no eTIMS invoice',
      why: `Since ${fmtDay(s.etimsStartDate)} KRA sees your eTIMS sales and expects your return to match. A sale with no eTIMS invoice is a gap either way.`,
      items: noEtims.map(o => orderItem(o, `should be for ${money(orderFigures(o, s).etimsShouldCover)}`)),
    },
    {
      id: 'etims_full_amount', tone: 'bad',
      title: 'Agent orders with eTIMS for the full amount',
      why: 'The eTIMS invoice should be for your fee only. Invoicing the whole amount tells KRA the client\'s money was your sale.',
      items: fullAmount.map(o => orderItem(o, `eTIMS ${money(o.etimsAmountKsh || 0)}, your fee ${money(orderFigures(o, s).income)}`)),
    },
    {
      id: 'missing_docs', tone: 'warn',
      title: 'Orders missing paperwork',
      why: 'Supplier receipts, proof of payment and the client invoice are what back up an agent order if KRA asks.',
      items: missingDocs.map(({ o, h }) => orderItem(o, `missing: ${h.missing.join(', ')}`)),
    },
    {
      id: 'import_no_customs', tone: 'warn',
      title: 'Imports not in customs records under your PIN',
      why: 'Your agent clears goods in their own name, so KRA\'s customs records show nothing under your PIN. An eTIMS invoice from the agent with your PIN fills that gap.',
      items: [
        ...importOrders.map(o => orderItem(o, 'no customs record under your PIN, no agent eTIMS invoice')),
        ...importExpenses.map(e => expenseItem(e, `${money(e.amountKsh)} — no customs record, no eTIMS`)),
      ],
    },
    {
      id: 'expense_unverified', tone: 'warn',
      title: 'Expenses without eTIMS + your PIN',
      why: 'KRA may refuse a cost that has no eTIMS invoice carrying your PIN. These are your "at risk" costs.',
      items: unverified.map(e => expenseItem(e, money(e.amountKsh))),
    },
    {
      id: 'untagged', tone: 'warn',
      title: 'Bank and Till payments not yet tagged',
      why: 'Every I&M and Till transaction needs to be marked business, personal, owner\'s pay or client money.',
      items: untagged.map(t => txnItem(t, `${t.direction === 'in' ? 'in' : 'out'} ${money(t.amountKsh)} · ${CHANNEL_NAME[t.channel] || t.channel}`)),
      pending: txns.length === 0 ? 'Import an M-Pesa, Till or bank statement to start.' : undefined,
    },
    {
      id: 'income_no_order', tone: 'bad',
      title: 'Business money in with no order',
      why: 'KRA can see money landing in your Till and bank. A business payment that no order explains is a sale missing from your figures — link it to its order, or add the order.',
      items: unexplained.map(t => txnItem(t, `${money(t.amountKsh)} · ${CHANNEL_NAME[t.channel] || t.channel}`)),
      pending: txns.length === 0 ? 'Import a statement to start.' : undefined,
    },
    {
      id: 'cancelled_no_credit_note', tone: 'bad',
      title: 'Cancelled orders with eTIMS but no credit note',
      why: 'An eTIMS invoice stays on KRA\'s books until a credit note cancels it — otherwise it counts as a sale you never made.',
      items: cancelledNoCredit.map(o => orderItem(o, `eTIMS ${o.etimsInvoiceNo}`)),
    },
    {
      id: 'missing_cost', tone: 'warn',
      title: 'Sales with no cost or no fee recorded',
      why: 'A stock sale with no buying price makes your profit look bigger than it is. An agent order with no fee hides your real income.',
      items: noCostOrFee.map(o => orderItem(o, !orderFigures(o, s).costMissing ? 'agent order — no service fee'
        : o.importId ? `imported from your sheet — no cost recorded, so all ${money(orderFigures(o, s).income)} counts as income`
        : 'stock sale — no buying price')),
    },
  ];
};
