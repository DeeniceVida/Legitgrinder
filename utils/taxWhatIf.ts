// What-if: try a deal against this year's figures without saving it.
//
// The deal is turned into an order, run through the same engine as the real
// orders, and the year is summed again with it in. Nothing is stored; "Save as
// a real order" turns the same deal into a tax_orders row.

import {
  TaxExpense, TaxOrder, TaxOrderRow, TaxOrderType, TaxSettings, YearSummary,
  incomeTax, orderFigures, OrderFigures, summariseYear, turnoverTax,
} from './taxEngine';

export interface ProposedDeal {
  type: TaxOrderType;
  description: string;
  clientName?: string;
  /** YYYY-MM-DD; today when left out. */
  date?: string;
  // AGENT: client money passing through, plus his fees
  itemCostKsh?: number;
  passthroughShippingKsh?: number;
  serviceFeeKsh?: number;
  personalFeeKsh?: number;
  // STOCK: his own goods
  salePriceKsh?: number;
  qty?: number;
  unitLandedCostKsh?: number | null;
  // SHIPPING_ONLY
  clientChargeKsh?: number;
  agentChargeKsh?: number;
}

const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** What stops a deal being worked out. Empty = good to go. */
export const dealProblems = (d: ProposedDeal): string[] => {
  const out: string[] = [];
  if (d.type === 'AGENT' && num(d.serviceFeeKsh) + num(d.personalFeeKsh) <= 0)
    out.push('Add your fee — on an agent deal the fee is your income.');
  if (d.type === 'STOCK' && num(d.salePriceKsh) <= 0) out.push('Add the selling price.');
  if (d.type === 'SHIPPING_ONLY' && num(d.clientChargeKsh) <= 0) out.push("Add what the client pays for shipping.");
  if (d.type === 'SHIPPING_ONLY' && num(d.agentChargeKsh) > num(d.clientChargeKsh))
    out.push("Your agent charges more than the client pays — that's a loss on this deal.");
  if (d.date && !DAY.test(d.date)) out.push('The date should look like 2026-12-19.');
  return out;
};

/** The deal as an order, ready for the engine. Never saved. */
export const dealToOrder = (d: ProposedDeal, today: string): TaxOrder => ({
  key: 'whatif', source: 'manual',
  date: d.date && DAY.test(d.date) ? d.date : today,
  clientName: d.clientName || '', type: d.type, typeGuessed: false,
  description: d.description || 'Proposed deal', status: 'paid_in_full',
  itemCostKsh: num(d.itemCostKsh), passthroughShippingKsh: num(d.passthroughShippingKsh),
  serviceFeeKsh: num(d.serviceFeeKsh), personalFeeKsh: num(d.personalFeeKsh),
  salePriceKsh: num(d.salePriceKsh), qty: num(d.qty) || 1,
  unitLandedCostKsh: d.unitLandedCostKsh != null && num(d.unitLandedCostKsh) > 0 ? num(d.unitLandedCostKsh) : null,
  clientChargeKsh: num(d.clientChargeKsh), agentChargeKsh: num(d.agentChargeKsh),
  excluded: false,
});

/** The deal as a tax_orders row — what "Save as a real order" stores. Only its own type's figures. */
export const dealToRow = (d: ProposedDeal, today: string): Omit<TaxOrderRow, 'id'> => {
  const o = dealToOrder(d, today);
  const base = { date: o.date, clientName: o.clientName || null, type: o.type, description: o.description, status: 'quoted' as const };
  if (o.type === 'AGENT') return { ...base, itemCostKsh: o.itemCostKsh, passthroughShippingKsh: o.passthroughShippingKsh, serviceFeeKsh: o.serviceFeeKsh, personalFeeKsh: o.personalFeeKsh };
  if (o.type === 'SHIPPING_ONLY') return { ...base, clientChargeKsh: o.clientChargeKsh, agentChargeKsh: o.agentChargeKsh };
  return { ...base, salePriceKsh: o.salePriceKsh, qty: o.qty, unitLandedCostKsh: o.unitLandedCostKsh };
};

/** The figures that move when a deal comes in. */
export interface WhatIfFigures {
  turnover: number;
  profitVerified: number;
  profitIfAllAllowed: number;
  incomeTaxVerified: number;
  incomeTaxIfAllAllowed: number;
  totTax: number;
}

export interface WhatIfResult {
  deal: ProposedDeal;
  order: TaxOrder;
  figures: OrderFigures;
  year: number;
  /** Year to date, before and after. */
  before: WhatIfFigures;
  after: WhatIfFigures;
  /** On course for by 31 Dec. The deal is added ONCE — a one-off isn't scaled up like the year so far. */
  projectedBefore: WhatIfFigures;
  projectedAfter: WhatIfFigures;
  /** The TOT line (lower threshold) and where turnover sits against it. */
  totLine: number;
  turnoverGapBefore: number;
  turnoverGapAfter: number;
  /** The deal takes the year over the TOT line when it wasn't before. */
  crossesTotLine: boolean;
}

const pick = (y: YearSummary): WhatIfFigures => ({
  turnover: y.turnover, profitVerified: y.profitVerified, profitIfAllAllowed: y.profitIfAllAllowed,
  incomeTaxVerified: y.incomeTaxVerified, incomeTaxIfAllAllowed: y.incomeTaxIfAllAllowed, totTax: y.totTax,
});

const pickProjected = (y: YearSummary): WhatIfFigures => ({
  turnover: y.projection.turnover, profitVerified: y.projection.profitVerified,
  profitIfAllAllowed: y.projection.profitIfAllAllowed, incomeTaxVerified: y.projection.incomeTaxVerified,
  incomeTaxIfAllAllowed: y.projection.incomeTaxIfAllAllowed, totTax: y.projection.totTax,
});

/** Run a deal against the year it falls in, without saving anything. */
export const simulateDeal = (
  orders: TaxOrder[], expenses: TaxExpense[], s: TaxSettings, deal: ProposedDeal, today: string,
): WhatIfResult => {
  const order = dealToOrder(deal, today);
  const year = Number(order.date.slice(0, 4));
  const figures = orderFigures(order, s);
  const sumBefore = summariseYear(orders, expenses, s, year, today);
  const sumAfter = summariseYear([...orders, order], expenses, s, year, today);

  const pb = pickProjected(sumBefore);
  const pTurnover = pb.turnover + figures.turnover;
  const pProfitV = pb.profitVerified + figures.profit;
  const pProfitA = pb.profitIfAllAllowed + figures.profit;
  const projectedAfter: WhatIfFigures = {
    turnover: pTurnover, profitVerified: pProfitV, profitIfAllAllowed: pProfitA,
    incomeTaxVerified: incomeTax(pProfitV, s), incomeTaxIfAllAllowed: incomeTax(pProfitA, s),
    totTax: turnoverTax(pTurnover, s),
  };
  const before = pick(sumBefore);
  const after = pick(sumAfter);
  return {
    deal, order, figures, year, before, after, projectedBefore: pb, projectedAfter,
    totLine: s.totLower,
    turnoverGapBefore: s.totLower - before.turnover,
    turnoverGapAfter: s.totLower - after.turnover,
    crossesTotLine: before.turnover <= s.totLower && after.turnover > s.totLower,
  };
};

/** after − before, for each figure. */
export const whatIfDelta = (b: WhatIfFigures, a: WhatIfFigures): WhatIfFigures => ({
  turnover: a.turnover - b.turnover,
  profitVerified: a.profitVerified - b.profitVerified,
  profitIfAllAllowed: a.profitIfAllAllowed - b.profitIfAllAllowed,
  incomeTaxVerified: a.incomeTaxVerified - b.incomeTaxVerified,
  incomeTaxIfAllAllowed: a.incomeTaxIfAllAllowed - b.incomeTaxIfAllAllowed,
  totTax: a.totTax - b.totTax,
});
