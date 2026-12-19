import {
  TaxOrder, TaxExpense, TaxSettings, TaxOrderType, orderFigures, statusCounts, isOverhead, expenseVerified, ownerPin,
} from './taxEngine';
import type { TaxTransaction } from './taxImport';
import { TaxShipment, shipmentPapers } from './taxShipments';
import { needsIdentifying, linkedPaymentKeys } from './taxIdentify';

/**
 * Records health — the "don't get bitten" panel (build spec §5.3, reworked by
 * the paperwork change request).
 *
 * Each check is one way a return can be questioned, and lists the exact
 * orders, expenses or payments to fix. Every check has a severity:
 *
 *   critical   changes the tax figures (a sale with no payment record, no
 *              eTIMS after registration, no cost or fee recorded…)
 *   important  weakens a cost claim (an expense with no eTIMS + his PIN…)
 *   optional   nice to have — hidden unless he asks (supplier receipts where
 *              his own invoice already shows the breakdown…)
 *
 * The headline count is critical + important only. Customs records under his
 * PIN are never asked for: his agent clears goods in their own name.
 *
 * Pure: no database, no React — scripts/verify/test-tax-health.mjs checks it.
 */

export type DocumentKind =
  'client_invoice' | 'proforma' | 'etims_invoice' | 'supplier_receipt' | 'card_or_bank_proof' |
  'agent_etims_invoice' | 'delivery_note' | 'credit_note' | 'client_payment_proof' | 'agent_invoice' | 'agent_receipt';

export const DOCUMENT_KINDS: DocumentKind[] = [
  'client_invoice', 'client_payment_proof', 'proforma', 'etims_invoice', 'supplier_receipt', 'card_or_bank_proof',
  'agent_etims_invoice', 'agent_invoice', 'agent_receipt', 'delivery_note', 'credit_note'];

export const DOCUMENT_LABEL: Record<DocumentKind, string> = {
  client_invoice: 'Client invoice', client_payment_proof: 'Proof the client paid (M-Pesa / bank)',
  proforma: 'Proforma', etims_invoice: 'eTIMS invoice',
  supplier_receipt: 'Supplier receipt', card_or_bank_proof: 'Card / bank proof you paid the supplier',
  agent_etims_invoice: "Agent's eTIMS invoice", delivery_note: 'Delivery note', credit_note: 'Credit note',
  agent_invoice: "Shipping agent's invoice", agent_receipt: "Shipping agent's receipt",
};

export interface TaxDocument {
  id: string;
  /** The order it belongs to ('inv:…' / 'man:…'), or null when it belongs to an expense. */
  orderKey?: string | null;
  expenseId?: string | null;
  /** The shipment it belongs to (an agent invoice or receipt). */
  shipmentId?: string | null;
  kind: DocumentKind;
  /** Path inside the private storage bucket. Null when the paper is kept elsewhere. */
  filePath?: string | null;
  fileName?: string | null;
  /** E.g. "paper file, drawer 2" or "WhatsApp from supplier, 3 Nov". */
  note?: string | null;
  uploadedAt: string;
}

/**
 * The paperwork each kind of order MUST have. Each inner list is "any one of
 * these".
 *
 *  - AGENT / SHIPPING_ONLY: his client invoice (it shows buying price,
 *    shipping and fee) and proof the client paid.
 *  - STOCK: only the sale record — the payment. The supplier and shipment
 *    paperwork belongs to the stock batch, never to each sale.
 *
 * Proof the client paid is the M-Pesa / bank code on the invoice, a Till or
 * bank statement line linked to the order, or an uploaded proof.
 */
export const REQUIRED_DOCS: Record<TaxOrderType, DocumentKind[][]> = {
  AGENT: [['client_invoice'], ['client_payment_proof']],
  STOCK: [['client_payment_proof']],
  SHIPPING_ONLY: [['client_invoice'], ['client_payment_proof']],
};

/** Good to keep, never counted as missing. */
export const NICE_TO_HAVE_DOCS: Partial<Record<TaxOrderType, DocumentKind[][]>> = {
  AGENT: [['supplier_receipt', 'card_or_bank_proof']],
};

export interface DocHealth { required: number; have: number; missing: string[]; paid: boolean }

/** Orders that a Till / bank line has been linked to — that line is the proof the client paid. */
export const paidOrderKeys = (txns: TaxTransaction[]): Set<string> =>
  new Set(txns.filter(t => t.direction === 'in' && t.orderKey
    && (t.tag === 'business_income' || t.tag === 'client_disbursement')).map(t => t.orderKey as string));

const kindsFor = (o: TaxOrder, docs: TaxDocument[], paid: Set<string>) => {
  const kinds = new Set(docs.filter(d => d.orderKey === o.key).map(d => d.kind));
  // An invoice raised in this dashboard IS the client invoice; so is a row of his own invoice sheet.
  if (o.source === 'invoice' || o.importId) kinds.add('client_invoice');
  if ((o.paymentRef && o.paymentRef.trim()) || paid.has(o.key)) kinds.add('client_payment_proof');
  return kinds;
};

export const docHealth = (o: TaxOrder, docs: TaxDocument[], paid: Set<string> = new Set()): DocHealth => {
  const kinds = kindsFor(o, docs, paid);
  const groups = REQUIRED_DOCS[o.type];
  const missing = groups.filter(g => !g.some(k => kinds.has(k))).map(g => g.map(k => DOCUMENT_LABEL[k]).join(' or '));
  return { required: groups.length, have: groups.length - missing.length, missing, paid: kinds.has('client_payment_proof') };
};

export type HealthRef = { kind: 'order'; key: string } | { kind: 'expense'; id: string } | { kind: 'transaction'; id: string }
  | { kind: 'shipment'; id: string };
export interface HealthItem { ref: HealthRef; label: string; detail: string }
export type HealthSeverity = 'critical' | 'important' | 'optional';
export interface HealthFlag {
  id: string;
  title: string;
  why: string;
  severity: HealthSeverity;
  items: HealthItem[];
  /** Set when the check can't run yet, saying what it waits on. */
  pending?: string;
}

/** The number at the top of the panel: critical + important. Optional never counts. */
export const headlineCount = (flags: HealthFlag[]) =>
  flags.filter(f => !f.pending && f.severity !== 'optional').reduce((t, f) => t + f.items.length, 0);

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
const shipmentItem = (sh: TaxShipment, detail: string): HealthItem =>
  ({ ref: { kind: 'shipment', id: sh.id }, label: `${fmtDay(sh.date)} · ${sh.agent || 'shipment'} · ${money(sh.amountKsh)}`, detail });
const CHANNEL_NAME: Record<string, string> = { till: 'Till', bank_kes: 'I&M KES', bank_usd: 'I&M USD', card: 'Card', mpesa_personal: 'Personal M-Pesa', cash: 'Cash' };

const IMPORT_CATEGORIES = new Set(['goods_import', 'freight_clearance']);

/** Why an order's cost or fee is missing, in his words. */
const costDetail = (o: TaxOrder, s: TaxSettings) => {
  const f = orderFigures(o, s);
  if (o.importId && f.costMissing) return `imported from your sheet — no cost recorded, so all ${money(f.income)} counts as income`;
  if (f.costMissing) return 'stock sale — no buying price, so profit looks bigger than it is';
  if (o.breakdownMissing) return `invoice shows only the total (${money(f.grossTurnover)}) — no buying price, shipping or fee, so it counts as KES 0 income`;
  return `no service fee on the invoice — counts as KES 0 income out of ${money(f.grossTurnover)}`;
};

export const recordsHealth = (
  orders: TaxOrder[], expenses: TaxExpense[], docs: TaxDocument[], s: TaxSettings, year: number,
  txns: TaxTransaction[] = [], shipments: TaxShipment[] = [],
): HealthFlag[] => {
  const inYear = orders.filter(o => o.date.startsWith(`${year}-`) && !o.excluded);
  const allLive = inYear.filter(o => statusCounts(o.status));
  // Sales that don't say who or what wait in "To identify" — no paperwork chased until he knows.
  const live = allLive.filter(o => !needsIdentifying(o));
  const exp = expenses.filter(e => e.date.startsWith(`${year}-`));
  const hasDoc = (pred: (d: TaxDocument) => boolean) => docs.some(pred);
  const paid = new Set([...paidOrderKeys(txns), ...linkedPaymentKeys(orders)]);

  const noEtims = allLive.filter(o => !o.etimsInvoiceNo && o.date >= s.etimsStartDate);

  const fullAmount = allLive.filter(o => {
    if (!o.etimsInvoiceNo || o.type === 'STOCK' || !s.treatDisbursementsAsPassThrough) return false;
    return (o.etimsAmountKsh || 0) > orderFigures(o, s).income + 1;
  });

  const health = live.map(o => ({ o, h: docHealth(o, docs, paid) }));
  const noPayment = health.filter(x => !x.h.paid);
  // Paperwork other than the payment (that has its own check above it).
  const payLabel = DOCUMENT_LABEL.client_payment_proof;
  const missingDocs = health
    .map(x => ({ ...x, other: x.h.missing.filter(m => m !== payLabel) }))
    .filter(x => x.other.length > 0);

  const niceToHave = live.filter(o => {
    const groups = NICE_TO_HAVE_DOCS[o.type];
    if (!groups || o.ownProduct) return false;
    const kinds = kindsFor(o, docs, paid);
    return groups.some(g => !g.some(k => kinds.has(k)));
  });
  const agentEtims = exp.filter(e => e.tag === 'business' && IMPORT_CATEGORIES.has(e.category)
    && !e.hasEtimsWithMyPin && !hasDoc(d => d.expenseId === e.id && d.kind === 'agent_etims_invoice'));

  const unverified = exp.filter(e => isOverhead(e) && !expenseVerified(e));

  const yearShipments = shipments.filter(sh => sh.date.startsWith(`${year}-`));
  const shipNoPapers = yearShipments.map(sh => ({ sh, p: shipmentPapers(sh, docs) })).filter(x => !x.p.invoice || !x.p.receipt);
  const shipNoEtims = yearShipments.filter(sh => !sh.agentEtimsWithMyPin
    && !docs.some(d => d.shipmentId === sh.id && d.kind === 'agent_etims_invoice'));

  const cancelledNoCredit = inYear.filter(o => o.status === 'cancelled' && o.etimsInvoiceNo
    && !hasDoc(d => d.orderKey === o.key && d.kind === 'credit_note'));

  const noCostOrFee = allLive.filter(o => { const f = orderFigures(o, s); return f.costMissing || f.feeMissing; });

  const yearTxns = txns.filter(t => t.date.startsWith(`${year}-`));
  const untagged = yearTxns.filter(t => !t.tag);
  // Business money in that no order explains: if it was a sale, the sale is missing from the books.
  const unexplained = yearTxns.filter(t => t.direction === 'in' && t.tag === 'business_income' && !t.orderKey);

  return [
    // --- critical: these change the tax figures ---------------------------
    {
      id: 'missing_cost', severity: 'critical',
      title: 'Orders with no cost or no fee recorded',
      why: 'Without a fee an agent order counts as no income at all; without a buying price a stock sale looks like pure profit. Either way the tax figures are wrong.',
      items: noCostOrFee.map(o => orderItem(o, costDetail(o, s))),
    },
    {
      id: 'no_payment_record', severity: 'critical',
      title: 'Sales with no payment record',
      why: 'Proof the client paid — the M-Pesa or bank code — ties each sale to the money KRA can see in your Till and bank.',
      items: noPayment.map(({ o }) => orderItem(o, o.source === 'invoice'
        ? 'no M-Pesa / bank code on the invoice — paste it there, link a Till or bank line, or attach proof'
        : 'link the Till or bank line it came in on, or attach proof')),
    },
    {
      id: 'no_etims', severity: 'critical',
      title: 'Sales with no eTIMS invoice',
      why: `Since ${fmtDay(s.etimsStartDate)} KRA sees your eTIMS sales and expects your return to match. Sales before that date never need one.`
        + (ownerPin(s) ? ` Issue them on eTIMS under your PIN ${ownerPin(s)}.` : ' Add your KRA PIN in Settings to have it shown here.'),
      items: noEtims.map(o => orderItem(o, `should be for ${money(orderFigures(o, s).etimsShouldCover)}`)),
    },
    {
      id: 'etims_full_amount', severity: 'critical',
      title: 'Agent orders with eTIMS for the full amount',
      why: 'The eTIMS invoice should be for your fee only. Invoicing the whole amount tells KRA the client\'s money was your sale.',
      items: fullAmount.map(o => orderItem(o, `eTIMS ${money(o.etimsAmountKsh || 0)}, your fee ${money(orderFigures(o, s).income)}`)),
    },
    {
      id: 'cancelled_no_credit_note', severity: 'critical',
      title: 'Cancelled orders with eTIMS but no credit note',
      why: 'An eTIMS invoice stays on KRA\'s books until a credit note cancels it — otherwise it counts as a sale you never made.',
      items: cancelledNoCredit.map(o => orderItem(o, `eTIMS ${o.etimsInvoiceNo}`)),
    },
    {
      id: 'income_no_order', severity: 'critical',
      title: 'Business money in with no order',
      why: 'KRA can see money landing in your Till and bank. A business payment that no order explains is a sale missing from your figures — link it to its order, or add the order.',
      items: unexplained.map(t => txnItem(t, `${money(t.amountKsh)} · ${CHANNEL_NAME[t.channel] || t.channel}`)),
      pending: txns.length === 0 ? 'Import a statement to start.' : undefined,
    },
    // --- important: these weaken a cost claim -----------------------------
    {
      id: 'missing_docs', severity: 'important',
      title: 'Orders with no client invoice',
      why: 'Your own invoice — buying price, shipping and fee — is what backs up an order typed in by hand. Invoices made in the dashboard already count.',
      items: missingDocs.map(({ o, other }) => orderItem(o, `missing: ${other.join(', ')}`)),
    },
    {
      id: 'shipment_papers', severity: 'important',
      title: 'Shipments without the agent\'s invoice or receipt',
      why: 'Your agent clears goods in their own name, so their invoice for the consignment and the receipt when you paid are your import evidence.',
      items: shipNoPapers.map(({ sh, p }) => shipmentItem(sh, `missing: ${[!p.invoice && 'agent invoice', !p.receipt && 'receipt'].filter(Boolean).join(' and ')}`)),
    },
    {
      id: 'expense_unverified', severity: 'important',
      title: 'Expenses without eTIMS + your PIN',
      why: `KRA may refuse a cost that has no eTIMS invoice carrying your PIN${ownerPin(s) ? ` (${ownerPin(s)})` : ''}. These are your "at risk" costs.`,
      items: unverified.map(e => expenseItem(e, money(e.amountKsh))),
    },
    {
      id: 'untagged', severity: 'important',
      title: 'Bank and Till payments not yet tagged',
      why: 'Every I&M and Till transaction needs to be marked business, personal, owner\'s pay or client money.',
      items: untagged.map(t => txnItem(t, `${t.direction === 'in' ? 'in' : 'out'} ${money(t.amountKsh)} · ${CHANNEL_NAME[t.channel] || t.channel}`)),
      pending: txns.length === 0 ? 'Import an M-Pesa, Till or bank statement to start.' : undefined,
    },
    // --- optional: nice to have, hidden by default -------------------------
    {
      id: 'supplier_receipt', severity: 'optional',
      title: 'Agent orders with no supplier receipt',
      why: 'Your invoice already shows the buying price, so this is extra backing only — a 1688 receipt or the card/bank proof you paid the supplier.',
      items: niceToHave.map(o => orderItem(o, 'no supplier receipt or card / bank proof')),
    },
    {
      id: 'agent_etims', severity: 'optional',
      title: 'Shipments and freight with no agent eTIMS',
      why: `An eTIMS invoice from your shipping agent carrying your PIN${ownerPin(s) ? ` (${ownerPin(s)})` : ''} makes the cost fully provable. The agent's invoice and receipt already back it up.`,
      items: [
        ...shipNoEtims.map(sh => shipmentItem(sh, 'no agent eTIMS with your PIN')),
        ...agentEtims.map(e => expenseItem(e, `${money(e.amountKsh)} — no agent eTIMS with your PIN`)),
      ],
    },
  ];
};
