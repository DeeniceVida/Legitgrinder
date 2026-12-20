// The tax check on the New Order form.
//
// Every invoice already becomes a tax order by itself (taxEngine.orderFromInvoice).
// What piled up was the detail nobody asked for at the time: which kind of deal
// it is, the fee, the buying price, the M-Pesa code, the eTIMS number. This reads
// the order AS IT IS BEING TYPED, with the same engine the Tax tab uses, says what
// it will count as and what is still missing, and gives the tax_orders row to
// save with it — so a new order is sorted the moment it is created.

import { Invoice, Product } from '../types';
import {
  OrderFigures, TaxOrder, TaxOrderRow, TaxOrderType, TaxSettings, applyRow, orderFigures, orderFromInvoice, ownerPin,
} from './taxEngine';
import { PLACEHOLDER_NAME } from './taxIdentify';

/** What he chose on the form. Blank = leave it as the invoice reads. */
export interface OrderTaxChoice {
  /** null until he taps one — then it is confirmed, not guessed. */
  type: TaxOrderType | null;
  /** SHIPPING_ONLY: what his shipping agent charges him, KES. */
  agentChargeKsh?: string;
  /** eTIMS invoice number, if he has issued it already. */
  etimsInvoiceNo?: string;
}

export interface TaxTodo {
  id: 'fee' | 'cost' | 'agent_charge' | 'payment_code' | 'etims' | 'who' | 'what';
  text: string;
  /** must = the order shows wrong figures until done; should = paperwork KRA can ask for; later = can be done after. */
  level: 'must' | 'should' | 'later';
}

export interface OrderTaxCheck {
  order: TaxOrder;
  figures: OrderFigures;
  /** What the invoice alone would be read as. */
  guessedType: TaxOrderType;
  todo: TaxTodo[];
  /** The order counts as a sale (paid or part-paid) — eTIMS and payment proof apply. */
  isSale: boolean;
  /** Kept so the row to save is built from exactly what was checked. */
  base: TaxOrder;
  inv: Invoice;
  settings: TaxSettings;
}

const num = (v: unknown) => { const x = Number(String(v ?? '').replace(/[,\s]/g, '')); return Number.isFinite(x) && x > 0 ? x : 0; };
const money = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;

/** Read a draft invoice as the Tax tab will, with his choices laid over it. */
export const checkNewOrder = (
  inv: Invoice, products: Product[], s: TaxSettings, choice: OrderTaxChoice, today: string,
): OrderTaxCheck => {
  // Tapped "Agent" on something that matches a shop product: read its lines as an import job.
  const base = orderFromInvoice(inv, choice.type === 'AGENT' ? [] : products, s);
  const guessedType = choice.type === 'AGENT' ? orderFromInvoice(inv, products, s).type : base.type;
  const row = choiceRow(choice, base, inv, s, guessedType);
  const order = row ? applyRow(base, { id: 'draft', ...row }) : base;
  const figures = orderFigures(order, s);
  const isSale = order.status !== 'quoted';
  const todo: TaxTodo[] = [];

  if (order.type === 'AGENT' && !order.ownProduct && figures.income <= 0) {
    todo.push({ id: 'fee', level: 'must', text: 'Add your service fee (the "+ Service fee" button). Without it this order shows no income for you and gets flagged.' });
  }
  if (order.type === 'STOCK' && figures.costMissing) {
    todo.push({ id: 'cost', level: 'must', text: 'Add what the goods cost you: Internal Cost Breakdown → Buying Price. Without it the whole sale counts as profit.' });
  }
  if (order.type === 'SHIPPING_ONLY' && !num(choice.agentChargeKsh)) {
    todo.push({ id: 'agent_charge', level: 'must', text: 'Add what your shipping agent charges you — your income is the difference.' });
  }
  if (!(order.description || '').trim()) {
    todo.push({ id: 'what', level: 'should', text: 'Say what was sold (item name or invoice title).' });
  }
  if ((!order.clientName.trim() || PLACEHOLDER_NAME.test(order.clientName)) && !order.clientPhone && !order.clientEmail) {
    todo.push({ id: 'who', level: 'should', text: "Add the client's name, phone or email — otherwise the sale lands in \"To identify\"." });
  }
  if (isSale && !(order.paymentRef || '').trim()) {
    todo.push({ id: 'payment_code', level: 'should', text: 'Add the M-Pesa / bank code — proof the client paid.' });
  }
  if (isSale && order.date >= s.etimsStartDate && !(order.etimsInvoiceNo || '').trim() && figures.etimsShouldCover > 0) {
    const pin = ownerPin(s);
    todo.push({
      id: 'etims', level: 'later',
      text: `Issue the eTIMS invoice for ${money(figures.etimsShouldCover)}${pin ? ` under your PIN ${pin}` : ''}, then type its number here (or later in the Tax tab).`,
    });
  }
  return { order, figures, guessedType, todo, isSale, base, inv, settings: s };
};

/** The fields his choices set, or null if he chose nothing the invoice doesn't already say. */
const choiceRow = (
  choice: OrderTaxChoice, base: TaxOrder, inv: Invoice, s: TaxSettings, guessed: TaxOrderType,
): Omit<TaxOrderRow, 'id'> | null => {
  const row: Omit<TaxOrderRow, 'id'> = {};
  if (choice.type) row.type = choice.type;
  // The Tax tab would read this invoice as a shop sale; keep the agent split it was checked with.
  if (choice.type === 'AGENT' && guessed === 'STOCK') {
    row.serviceFeeKsh = base.serviceFeeKsh; row.itemCostKsh = base.itemCostKsh; row.passthroughShippingKsh = base.passthroughShippingKsh;
  }
  // Re-marked as stock: what the goods cost him is the buying price typed on the form.
  if (choice.type === 'STOCK' && base.type !== 'STOCK') {
    const cost = num(inv.buyingPriceKES) * (inv.currency === 'USD' ? s.usdKshRate : 1);
    if (cost > 0) row.unitLandedCostKsh = cost;
  }
  if ((choice.type || base.type) === 'SHIPPING_ONLY') {
    // The client pays the invoice total; the agent's bill is what he passes on.
    row.clientChargeKsh = base.salePriceKsh || base.serviceFeeKsh + base.itemCostKsh + base.passthroughShippingKsh;
    row.agentChargeKsh = num(choice.agentChargeKsh);
  }
  const etims = (choice.etimsInvoiceNo || '').trim();
  if (etims) row.etimsInvoiceNo = etims.slice(0, 60);
  return Object.keys(row).length ? row : null;
};

/**
 * The tax_orders row to save with the new invoice, or null when the invoice
 * says everything already. A tapped type is always saved, so the order shows
 * as confirmed rather than guessed.
 */
export const taxRowForNewInvoice = (
  check: OrderTaxCheck, choice: OrderTaxChoice, invoiceId: string, today: string,
): Omit<TaxOrderRow, 'id'> | null => {
  const base = choiceRow(choice, check.base, check.inv, check.settings, check.guessedType);
  if (!base) return null;
  const row: Omit<TaxOrderRow, 'id'> = { ...base, invoiceId };
  if (row.etimsInvoiceNo) { row.etimsAmountKsh = check.figures.etimsShouldCover; row.etimsIssuedAt = today; }
  return row;
};

export const TYPE_HELP: Record<TaxOrderType, string> = {
  AGENT: 'You buy with the client\'s money at the real price and add your fee. Only the fee is your income.',
  STOCK: 'Your own goods at your own price (or one price with the cost hidden). The whole sale is turnover.',
  SHIPPING_ONLY: 'The client already bought it; you arrange shipping. Your income is what they pay minus your agent\'s charge.',
};
