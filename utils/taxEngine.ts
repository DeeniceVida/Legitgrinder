import { PaymentStatus } from '../types';
import type { Invoice, Product } from '../types';
import { feeEarnedKES } from './invoiceMoney';
import { isShopSale } from './shopSale';

/**
 * The tax tracker's arithmetic. Pure: no database, no React, no clock unless
 * one is passed in. Everything the Tax tab shows is computed here, and
 * scripts/verify/test-tax-engine.mjs checks it against the worked examples in
 * the build spec.
 *
 * ESTIMATES ONLY — not tax advice. Every rate lives in TaxSettings, because
 * each Finance Act can change them; nothing below hard-codes a rate.
 */

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** One income tax band. `upTo` is the CUMULATIVE top of the band; null = no top. */
export interface TaxBand { upTo: number | null; rate: number }

export interface TaxSettings {
  bands: TaxBand[];
  personalRelief: number;
  totRate: number;
  totLower: number;
  totUpper: number;
  /**
   * AGENT orders: only his fees are income, the item cost and pass-through
   * shipping are the client's money passing through. To be confirmed with his
   * accountant — switch off to see totals the other way.
   */
  treatDisbursementsAsPassThrough: boolean;
  usdKshRate: number;
  rmbKshRate: number;
  airRateUsdPerKg: number;
  seaRateKshPerCbm: number;
  /** What he has already put aside towards this year's tax. */
  setAsideSoFarKsh: number;
  /** eTIMS registration — orders after this date are expected to carry an eTIMS invoice. */
  etimsStartDate: string;
  /**
   * His own KRA PIN (owner_kra_pin), typed in by him in Settings and kept in
   * the admin-only settings row. Never hard-coded, never in git. '' = not set.
   */
  ownerKraPin: string;
}

/** Values as understood in Dec 2026. Editable in the Tax tab → Settings. */
export const DEFAULT_TAX_SETTINGS: TaxSettings = {
  bands: [
    { upTo: 288_000, rate: 0.10 },
    { upTo: 388_000, rate: 0.25 },
    { upTo: 6_000_000, rate: 0.30 },
    { upTo: 9_600_000, rate: 0.325 },
    { upTo: null, rate: 0.35 },
  ],
  personalRelief: 28_800,
  totRate: 0.015,
  totLower: 1_000_000,
  totUpper: 25_000_000,
  treatDisbursementsAsPassThrough: true,
  usdKshRate: 129,
  rmbKshRate: 18,
  airRateUsdPerKg: 12,
  seaRateKshPerCbm: 67_000,
  setAsideSoFarKsh: 0,
  etimsStartDate: '2026-12-19',
  ownerKraPin: '',
};

/** A KRA PIN: A (person) or P (company), nine digits, a letter — e.g. A000000000X. */
export const KRA_PIN = /^[AP]\d{9}[A-Z]$/;

/** How he might type it (lower case, spaces, dashes) → how KRA writes it. */
export const normaliseKraPin = (v: string | null | undefined) => String(v || '').toUpperCase().replace(/[\s-]/g, '');

/** '' (not set yet) is allowed; anything else must be a real PIN shape. */
export const kraPinError = (v: string | null | undefined): string | null => {
  const p = normaliseKraPin(v);
  if (!p) return null;
  return KRA_PIN.test(p) ? null : 'A KRA PIN is a letter (A or P), 9 digits, then a letter — like A000000000X.';
};

/** His PIN when it is set and valid, for showing next to "with my PIN" checks. */
export const ownerPin = (s: Pick<TaxSettings, 'ownerKraPin'>): string | null => {
  const p = normaliseKraPin(s.ownerKraPin);
  return KRA_PIN.test(p) ? p : null;
};

// ---------------------------------------------------------------------------
// Tax formulas
// ---------------------------------------------------------------------------

/** Tax on the bands, before relief. */
export const bandTax = (taxable: number, bands: TaxBand[]): number => {
  let tax = 0, floor = 0;
  const p = Math.max(0, Number(taxable) || 0);
  for (const b of bands) {
    const top = b.upTo == null ? Infinity : b.upTo;
    if (p <= floor) break;
    tax += (Math.min(p, top) - floor) * b.rate;
    floor = top;
  }
  return Math.round(tax);
};

/** Income tax payable on a year's profit: bands minus personal relief, never below 0. */
export const incomeTax = (profit: number, s: Pick<TaxSettings, 'bands' | 'personalRelief'>): number =>
  Math.max(0, bandTax(profit, s.bands) - s.personalRelief);

/** Turnover Tax — only inside the (lower, upper] turnover window. */
export const turnoverTax = (turnover: number, s: Pick<TaxSettings, 'totRate' | 'totLower' | 'totUpper'>): number =>
  turnover > s.totLower && turnover <= s.totUpper ? Math.round(turnover * s.totRate) : 0;

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

export type TaxOrderType = 'AGENT' | 'STOCK' | 'SHIPPING_ONLY';
export type TaxOrderStatus =
  'quoted' | 'deposit_paid' | 'ordered' | 'in_transit' | 'delivered' | 'paid_in_full' | 'cancelled';

export const ORDER_STATUSES: TaxOrderStatus[] =
  ['quoted', 'deposit_paid', 'ordered', 'in_transit', 'delivered', 'paid_in_full', 'cancelled'];

/** No money has changed hands on a quote, and a cancelled order is not a sale. */
export const statusCounts = (s: TaxOrderStatus) => s !== 'quoted' && s !== 'cancelled';

/** One order as the tax maths sees it, wherever it came from. */
export interface TaxOrder {
  /** 'inv:<invoice id>' or 'man:<tax_orders id>'. */
  key: string;
  source: 'invoice' | 'manual';
  invoiceId?: string;
  invoiceNumber?: string;
  /** The tax_orders row holding this order's extra details, if there is one. */
  rowId?: string;
  date: string; // YYYY-MM-DD, Nairobi time
  clientName: string;
  clientKraPin?: string;
  type: TaxOrderType;
  /** True when the type was worked out from the invoice rather than chosen. */
  typeGuessed: boolean;
  description: string;
  status: TaxOrderStatus;
  // AGENT
  itemCostKsh: number;
  passthroughShippingKsh: number;
  serviceFeeKsh: number;
  personalFeeKsh: number;
  // STOCK
  salePriceKsh: number;
  qty: number;
  /** Per unit, all-in (goods + freight + clearance + local delivery). null = not recorded. */
  unitLandedCostKsh: number | null;
  // SHIPPING_ONLY
  clientChargeKsh: number;
  agentChargeKsh: number;
  // eTIMS
  etimsInvoiceNo?: string;
  etimsAmountKsh?: number;
  etimsIssuedAt?: string;
  /** Personal / not business — kept out of every total. */
  excluded: boolean;
  notes?: string;
  /** The import cleared customs under HIS KRA PIN (not the agent's), so KRA's customs records match. */
  customsUnderMyPin?: boolean;
  /** Invoice was in another currency and has been converted. */
  convertedFrom?: string;
  /**
   * What the client paid in total, from an imported sheet. Used when no cost is
   * recorded: until one is, the whole amount counts as his income — which is
   * how KRA would read it without paperwork.
   */
  receivedKsh?: number;
  /** Which import this order came from, if any. */
  importId?: string;
  /** The M-Pesa / Paystack code on the invoice — used to match statement lines. */
  paymentRef?: string;
  /** Money received against the invoice so far. */
  amountPaidKsh?: number;
  /**
   * What the client is charged in all, as the invoice says (in KES). On an
   * agent order the item cost, shipping, fee and personal fee are SHARES of
   * this — typing a shipping figure takes it out of the item cost, it does
   * not add to the total.
   */
  invoiceTotalKsh?: number;
  /** How the invoice itself splits that total, before anything typed in the Tax tab. */
  invoiceSplit?: { itemCostKsh: number; passthroughShippingKsh: number; serviceFeeKsh: number };
  /** The invoice records only a total: no line items, no buying price, shipping or fee. */
  breakdownMissing?: boolean;
  /** Which shipping agent carried it, as the invoice says. */
  shippingAgent?: string;
  /** Contact the invoice captured — helps him work out who an unclear sale was. */
  clientPhone?: string;
  clientEmail?: string;
  /** His own product (an eBook): the whole amount is his income, there is no supplier. */
  ownProduct?: boolean;
  /** What he decided about a sale that didn't say who or what ("To identify"). */
  identifyStatus?: 'described' | 'linked' | 'personal' | 'refund';
  /** "Same sale as" this order. */
  linkedOrderKey?: string;
}

export interface OrderFigures {
  /** What counts as HIS income. */
  income: number;
  /** Turnover under the current pass-through setting. */
  turnover: number;
  /** Turnover counting every shilling received, disbursements included. */
  grossTurnover: number;
  cogs: number;
  profit: number;
  /** STOCK sold with no cost recorded — profit is overstated until it is filled in. */
  costMissing: boolean;
  /** AGENT order with no fee recorded. */
  feeMissing: boolean;
  /** What the eTIMS invoice for this order should be made out for. */
  etimsShouldCover: number;
}

const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export const orderFigures = (o: TaxOrder, s: Pick<TaxSettings, 'treatDisbursementsAsPassThrough'>): OrderFigures => {
  const pass = s.treatDisbursementsAsPassThrough;
  if (o.type === 'AGENT') {
    const disb = n(o.itemCostKsh) + n(o.passthroughShippingKsh);
    // Imported from his sheet with the amount received; once he fills in the
    // cost (and no fee), the fee is what's left: received − cost.
    const derivedFee = n(o.receivedKsh) > 0 && disb > 0 && !n(o.serviceFeeKsh) && !n(o.personalFeeKsh)
      ? Math.max(0, n(o.receivedKsh) - disb) : null;
    const income = derivedFee ?? n(o.serviceFeeKsh) + n(o.personalFeeKsh);
    // Imported with only the amount received: no cost proven, so none excluded.
    if (n(o.receivedKsh) > 0 && income + disb === 0) {
      const r = n(o.receivedKsh);
      return { income: r, turnover: r, grossTurnover: r, cogs: 0, profit: r,
        costMissing: true, feeMissing: false, etimsShouldCover: r };
    }
    return {
      income, turnover: pass ? income : income + disb, grossTurnover: income + disb,
      cogs: 0, profit: income, costMissing: false, feeMissing: income <= 0,
      etimsShouldCover: pass ? income : income + disb,
    };
  }
  if (o.type === 'SHIPPING_ONLY') {
    const income = n(o.clientChargeKsh) - n(o.agentChargeKsh);
    const gross = n(o.clientChargeKsh);
    return {
      income, turnover: pass ? income : gross, grossTurnover: gross,
      cogs: 0, profit: income, costMissing: false, feeMissing: income <= 0,
      etimsShouldCover: pass ? income : gross,
    };
  }
  const qty = n(o.qty) || 1;
  const revenue = n(o.salePriceKsh) * qty;
  const known = o.unitLandedCostKsh != null && n(o.unitLandedCostKsh) > 0;
  const cogs = known ? n(o.unitLandedCostKsh) * qty : 0;
  return {
    income: revenue, turnover: revenue, grossTurnover: revenue,
    cogs, profit: revenue - cogs, costMissing: !known, feeMissing: false,
    etimsShouldCover: revenue,
  };
};

// ---------------------------------------------------------------------------
// Turning his invoices into tax orders
// ---------------------------------------------------------------------------

const FEE_LINE = /\b(service|handling|commission|agent)\s*fee\b/i;
const SHIP_LINE = /shipping|freight|delivery|clearing|clearance/i;

/** A calendar date in Nairobi — an invoice raised at 01:00 on 1 Jan is a January sale. */
export const nairobiDate = (iso?: string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return String(iso).slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};

const invoiceStatus = (inv: Invoice): TaxOrderStatus => {
  const paid = n(inv.amountPaidKES);
  if (inv.isPaid || inv.paymentStatus === PaymentStatus.PAID) return 'paid_in_full';
  if (paid > 0 || inv.paymentStatus === PaymentStatus.PARTIALLY_PAID) return 'deposit_paid';
  return 'quoted';
};

/**
 * Read an invoice as a tax order. Nothing is guessed that the invoice does not
 * say: a stock sale with no buying price shows its cost as missing, not zero.
 */
export const orderFromInvoice = (
  inv: Invoice, products: Product[], s: Pick<TaxSettings, 'usdKshRate'>,
): TaxOrder => {
  const fx = inv.currency === 'USD' ? s.usdKshRate : 1;
  const total = n(inv.totalKES) * fx;
  const stock = isShopSale(inv, products);
  const base: TaxOrder = {
    key: `inv:${inv.id}`, source: 'invoice', invoiceId: inv.id, invoiceNumber: inv.invoiceNumber,
    date: nairobiDate(inv.createdAt || inv.date), clientName: inv.clientName || '',
    type: stock ? 'STOCK' : 'AGENT', typeGuessed: true,
    description: inv.productName || '', status: invoiceStatus(inv),
    itemCostKsh: 0, passthroughShippingKsh: 0, serviceFeeKsh: 0, personalFeeKsh: 0,
    salePriceKsh: 0, qty: 1, unitLandedCostKsh: null,
    clientChargeKsh: 0, agentChargeKsh: 0,
    excluded: false,
    convertedFrom: fx !== 1 ? `${inv.currency} ${n(inv.totalKES).toLocaleString('en-US')}` : undefined,
    paymentRef: inv.paystackReference || undefined,
    shippingAgent: inv.shippingAgent || undefined,
    clientPhone: inv.clientWhatsapp || undefined,
    clientEmail: inv.clientEmail || undefined,
    amountPaidKsh: (inv.isPaid ? Math.max(n(inv.totalKES), n(inv.amountPaidKES)) : n(inv.amountPaidKES)) * fx,
    invoiceTotalKsh: total,
  };
  // An eBook is his own product, sold online: every shilling is his fee, nothing passes through.
  if (/^\s*eBook:/i.test(inv.productName || '') && !(inv.items || []).length) {
    return { ...base, ownProduct: true, serviceFeeKsh: total };
  }
  if (stock) {
    const cost = n(inv.buyingPriceKES) * fx;
    return { ...base, salePriceKsh: total, qty: 1, unitLandedCostKsh: cost > 0 ? cost : null };
  }
  const items = inv.items || [];
  const recorded = feeEarnedKES(inv) * fx;
  // No fee line and no fee box, but the buying price and shipping are filled in:
  // what is left of the total is his fee.
  const boxCosts = (n(inv.buyingPriceKES) + n(inv.shippingFeeKES) + n(inv.logisticsCostKES)) * fx;
  const fee = Math.min(total, recorded > 0 ? recorded : n(inv.buyingPriceKES) > 0 ? Math.max(0, total - boxCosts) : 0);
  const shipFromLines = items
    .filter(i => !FEE_LINE.test(i.name || '') && SHIP_LINE.test(i.name || ''))
    .reduce((t, i) => t + n(i.priceKES) * (n(i.quantity) || 1), 0) * fx;
  const ship = items.length ? shipFromLines : (n(inv.shippingFeeKES) + n(inv.logisticsCostKES)) * fx;
  const disb = Math.max(0, total - fee);
  const breakdownMissing = !items.length && !fee && !n(inv.buyingPriceKES) && !n(inv.shippingFeeKES) && !n(inv.logisticsCostKES);
  const split = {
    serviceFeeKsh: fee,
    passthroughShippingKsh: Math.min(ship, disb),
    itemCostKsh: Math.max(0, disb - Math.min(ship, disb)),
  };
  return { ...base, breakdownMissing, ...split, invoiceSplit: split };
};

/** The tax_orders row: either extra detail for one invoice, or a whole order of its own. */
export interface TaxOrderRow {
  id: string;
  invoiceId?: string | null;
  date?: string | null;
  clientName?: string | null;
  clientKraPin?: string | null;
  type?: TaxOrderType | null;
  description?: string | null;
  status?: TaxOrderStatus | null;
  itemCostKsh?: number | null;
  passthroughShippingKsh?: number | null;
  serviceFeeKsh?: number | null;
  personalFeeKsh?: number | null;
  salePriceKsh?: number | null;
  qty?: number | null;
  unitLandedCostKsh?: number | null;
  clientChargeKsh?: number | null;
  agentChargeKsh?: number | null;
  etimsInvoiceNo?: string | null;
  etimsAmountKsh?: number | null;
  /** M-Pesa / bank code for the client's payment, typed in or from his sheet. */
  paymentRef?: string | null;
  etimsIssuedAt?: string | null;
  excluded?: boolean | null;
  notes?: string | null;
  customsUnderMyPin?: boolean | null;
  receivedKsh?: number | null;
  importId?: string | null;
  identifyStatus?: TaxOrder['identifyStatus'] | null;
  linkedOrderKey?: string | null;
}

const OVERRIDABLE = [
  'date', 'clientName', 'clientKraPin', 'description', 'status',
  'itemCostKsh', 'passthroughShippingKsh', 'serviceFeeKsh', 'personalFeeKsh',
  'salePriceKsh', 'qty', 'unitLandedCostKsh', 'clientChargeKsh', 'agentChargeKsh',
  'etimsInvoiceNo', 'etimsAmountKsh', 'etimsIssuedAt', 'excluded', 'notes', 'customsUnderMyPin',
  'receivedKsh', 'importId', 'paymentRef', 'identifyStatus', 'linkedOrderKey',
] as const;

/** Lay a row's filled-in fields over an order. Blank fields leave the invoice's value. */
export const applyRow = (o: TaxOrder, row: TaxOrderRow): TaxOrder => {
  const out: any = { ...o, rowId: row.id };
  for (const k of OVERRIDABLE) {
    const v = (row as any)[k];
    if (v !== null && v !== undefined && v !== '') out[k] = v;
  }
  // Figures typed in (or imported from his sheet) fill the gap an invoice left.
  if (['itemCostKsh', 'passthroughShippingKsh', 'serviceFeeKsh', 'receivedKsh'].some(k => (row as any)[k] != null)) out.breakdownMissing = false;
  // An agent invoice: shipping or a fee typed in without an item cost is carved
  // OUT of the invoice total, and the item cost is what is left. (It used to
  // keep the invoice's item cost, so 20,000 shipping on a 60,000 invoice made
  // an 80,000 order.) Type an item cost too and all your figures are kept.
  const agent = (row.type || o.type) === 'AGENT';
  const carved = ['passthroughShippingKsh', 'serviceFeeKsh', 'personalFeeKsh'].some(k => (row as any)[k] != null && (row as any)[k] !== '');
  if (agent && o.source === 'invoice' && n(o.invoiceTotalKsh) > 0 && carved
      && (row.itemCostKsh == null || (row as any).itemCostKsh === '')) {
    out.itemCostKsh = Math.max(0, n(o.invoiceTotalKsh) - n(out.passthroughShippingKsh) - n(out.serviceFeeKsh) - n(out.personalFeeKsh));
  }
  // Personal money, a refund, or a sale already on another order: not income here.
  if (row.identifyStatus && row.identifyStatus !== 'described') out.excluded = true;
  if (row.type) {
    out.type = row.type;
    out.typeGuessed = false;
    // An import invoice re-marked as stock: the sale is the invoice total.
    if (row.type === 'STOCK' && o.type === 'AGENT' && row.salePriceKsh == null) {
      out.salePriceKsh = o.serviceFeeKsh + o.itemCostKsh + o.passthroughShippingKsh;
      out.qty = row.qty ?? 1;
    }
  }
  return out as TaxOrder;
};

export const orderFromRow = (row: TaxOrderRow): TaxOrder => applyRow({
  key: `man:${row.id}`, source: 'manual', rowId: row.id,
  date: row.date || '', clientName: '', type: row.type || 'AGENT', typeGuessed: false,
  description: '', status: 'paid_in_full',
  itemCostKsh: 0, passthroughShippingKsh: 0, serviceFeeKsh: 0, personalFeeKsh: 0,
  salePriceKsh: 0, qty: 1, unitLandedCostKsh: null, clientChargeKsh: 0, agentChargeKsh: 0,
  excluded: false,
}, { ...row, type: null });

/** Every order: one per invoice (with its row laid over it), plus the orders typed in by hand. */
export const buildOrders = (
  invoices: Invoice[], products: Product[], rows: TaxOrderRow[], s: Pick<TaxSettings, 'usdKshRate'>,
): TaxOrder[] => {
  const byInvoice = new Map(rows.filter(r => r.invoiceId).map(r => [r.invoiceId as string, r]));
  const fromInvoices = invoices.map(inv => {
    const o = orderFromInvoice(inv, products, s);
    const r = byInvoice.get(inv.id);
    return r ? applyRow(o, r) : o;
  });
  const manual = rows.filter(r => !r.invoiceId).map(orderFromRow);
  return [...fromInvoices, ...manual].sort((a, b) => b.date.localeCompare(a.date));
};

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

export type ExpenseCategory =
  'goods_import' | 'freight_clearance' | 'agent_fee' | 'local_delivery' | 'packaging' | 'shop_rent' |
  'transport' | 'internet_airtime' | 'bank_mpesa_charges' | 'marketing' | 'other';

export const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'goods_import', 'freight_clearance', 'agent_fee', 'local_delivery', 'packaging', 'shop_rent',
  'transport', 'internet_airtime', 'bank_mpesa_charges', 'marketing', 'other'];

export type MoneyChannel = 'till' | 'bank_kes' | 'bank_usd' | 'card' | 'mpesa_personal' | 'cash';
export const MONEY_CHANNELS: MoneyChannel[] = ['till', 'bank_kes', 'bank_usd', 'card', 'mpesa_personal', 'cash'];

export interface TaxExpense {
  id: string;
  date: string;
  amountKsh: number;
  channel: MoneyChannel;
  category: ExpenseCategory;
  description?: string;
  /** Tied to one order: its cost is already that order's COGS or the client's money. */
  orderKey?: string | null;
  hasEtimsWithMyPin: boolean;
  isImportWithCustomsRecord: boolean;
  tag: 'business' | 'personal' | 'owner_pay';
  /** Made from a statement line tagged as a business cost — removed with it. */
  sourcePaymentId?: string | null;
}

/** A cost KRA will accept: an eTIMS invoice with his PIN, or an import in customs records. */
export const expenseVerified = (e: TaxExpense) => e.hasEtimsWithMyPin || e.isImportWithCustomsRecord;

/**
 * Overheads only. An expense tied to an order is already counted — as a stock
 * sale's cost, or as client money on an agent job — so counting it again here
 * would deduct it twice. Owner's pay and personal spending are never deductible.
 */
export const isOverhead = (e: TaxExpense) => e.tag === 'business' && !e.orderKey;

// ---------------------------------------------------------------------------
// The year
// ---------------------------------------------------------------------------

export interface YearSummary {
  year: number;
  orderCount: number;
  agentIncome: number;
  shippingIncome: number;
  stockRevenue: number;
  stockCogs: number;
  turnover: number;
  grossTurnover: number;
  expensesVerified: number;
  expensesUnverified: number;
  profitVerified: number;
  profitIfAllAllowed: number;
  incomeTaxVerified: number;
  incomeTaxIfAllAllowed: number;
  totTax: number;
  /** STOCK sales with no cost recorded / AGENT orders with no fee recorded. */
  costMissingCount: number;
  feeMissingCount: number;
  projection: {
    factor: number;
    daysElapsed: number;
    daysInYear: number;
    turnover: number;
    profitVerified: number;
    profitIfAllAllowed: number;
    incomeTaxVerified: number;
    incomeTaxIfAllAllowed: number;
    totTax: number;
  };
  /** Higher of projected income tax (provable costs) and projected TOT. */
  higherEstimate: number;
  higherIs: 'income_tax' | 'tot';
  filingDeadline: string;
  daysToDeadline: number;
  monthsToDeadline: number;
  suggestedMonthlySetAside: number;
  /** 0 = clear, 1 = past 80% of the TOT line, 2 = over it. */
  totAlert: 0 | 1 | 2;
}

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayNumber = (s: string) => Math.floor(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86_400_000);

export const countsThisYear = (o: TaxOrder, year: number) =>
  !o.excluded && statusCounts(o.status) && o.date.startsWith(`${year}-`);

export const summariseYear = (
  orders: TaxOrder[], expenses: TaxExpense[], s: TaxSettings, year: number, today: string = ymd(new Date()),
): YearSummary => {
  const live = orders.filter(o => countsThisYear(o, year));
  let agentIncome = 0, shippingIncome = 0, stockRevenue = 0, stockCogs = 0, turnover = 0, grossTurnover = 0;
  let costMissingCount = 0, feeMissingCount = 0;
  for (const o of live) {
    const f = orderFigures(o, s);
    if (o.type === 'AGENT') agentIncome += f.income;
    else if (o.type === 'SHIPPING_ONLY') shippingIncome += f.income;
    else { stockRevenue += f.income; stockCogs += f.cogs; }
    turnover += f.turnover;
    grossTurnover += f.grossTurnover;
    if (f.costMissing) costMissingCount++;
    if (f.feeMissing) feeMissingCount++;
  }
  const over = expenses.filter(e => isOverhead(e) && e.date.startsWith(`${year}-`));
  const expensesVerified = over.filter(expenseVerified).reduce((t, e) => t + n(e.amountKsh), 0);
  const expensesUnverified = over.filter(e => !expenseVerified(e)).reduce((t, e) => t + n(e.amountKsh), 0);

  const profitVerified = agentIncome + shippingIncome + stockRevenue - stockCogs - expensesVerified;
  const profitIfAllAllowed = profitVerified - expensesUnverified;

  // Projection: a year in the past is already complete; the current one is
  // scaled up by the share of the year gone.
  const daysInYear = dayNumber(`${year + 1}-01-01`) - dayNumber(`${year}-01-01`);
  const ty = Number(today.slice(0, 4));
  const daysElapsed = ty > year ? daysInYear : ty < year ? 0 : dayNumber(today) - dayNumber(`${year}-01-01`) + 1;
  const factor = daysElapsed > 0 ? daysInYear / daysElapsed : 1;
  const pTurnover = Math.round(turnover * factor);
  const pProfitVerified = Math.round(profitVerified * factor);
  const pProfitAll = Math.round(profitIfAllAllowed * factor);
  const pIncomeTaxVerified = incomeTax(pProfitVerified, s);
  const pTot = turnoverTax(pTurnover, s);

  const higherIs = pTot > pIncomeTaxVerified ? 'tot' : 'income_tax';
  const higherEstimate = Math.max(pTot, pIncomeTaxVerified);

  const filingDeadline = `${year + 1}-06-30`;
  const daysToDeadline = Math.max(0, dayNumber(filingDeadline) - dayNumber(today));
  const monthsToDeadline = Math.max(1, Math.ceil(daysToDeadline / 30.44));
  const suggestedMonthlySetAside = Math.max(0, Math.ceil((higherEstimate - n(s.setAsideSoFarKsh)) / monthsToDeadline));

  return {
    year, orderCount: live.length,
    agentIncome, shippingIncome, stockRevenue, stockCogs, turnover, grossTurnover,
    expensesVerified, expensesUnverified, profitVerified, profitIfAllAllowed,
    incomeTaxVerified: incomeTax(profitVerified, s),
    incomeTaxIfAllAllowed: incomeTax(profitIfAllAllowed, s),
    totTax: turnoverTax(turnover, s),
    costMissingCount, feeMissingCount,
    projection: {
      factor, daysElapsed, daysInYear, turnover: pTurnover,
      profitVerified: pProfitVerified, profitIfAllAllowed: pProfitAll,
      incomeTaxVerified: pIncomeTaxVerified, incomeTaxIfAllAllowed: incomeTax(pProfitAll, s), totTax: pTot,
    },
    higherEstimate, higherIs, filingDeadline, daysToDeadline, monthsToDeadline, suggestedMonthlySetAside,
    totAlert: turnover > s.totLower ? 2 : turnover >= 0.8 * s.totLower ? 1 : 0,
  };
};
