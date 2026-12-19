import type { TaxOrder } from './taxEngine';
import type { TaxDocument } from './taxHealth';

/**
 * Shipments (paperwork change request §2.2).
 *
 * His shipping agent clears goods in the agent's own name and bills him per
 * consignment — "you owe X for N CBM" — then gives a receipt when he pays.
 * That agent invoice + receipt is the import evidence, in place of customs
 * records under his PIN. One shipment carries many orders; its bill is shared
 * out by CBM (sea) or kg (air), with a hand-typed amount allowed for any order.
 *
 * Pure: scripts/verify/test-tax-shipments.mjs checks it.
 */

export type ShipMode = 'sea' | 'air';

export interface ShipmentLink {
  id?: string;
  orderKey: string;
  /** This order's share of the consignment. Sea: CBM. Air: kg. */
  cbm?: number | null;
  weightKg?: number | null;
  /** A shilling amount typed in for this order, instead of its CBM / kg share. */
  overrideKsh?: number | null;
}

export interface TaxShipment {
  id: string;
  date: string;
  agent: string;
  mode: ShipMode;
  /** The consignment as the agent billed it. */
  cbm?: number | null;
  weightKg?: number | null;
  amountKsh: number;
  agentInvoiceRef?: string | null;
  receiptRef?: string | null;
  /** The agent's eTIMS invoice carries his PIN — nice to have, never required. */
  agentEtimsWithMyPin?: boolean;
  notes?: string | null;
  links: ShipmentLink[];
}

export interface AllocationLine {
  orderKey: string;
  shareKsh: number;
  basis: 'override' | 'cbm' | 'kg' | 'even' | 'missing';
}

export interface Allocation {
  lines: AllocationLine[];
  allocated: number;
  /** Bill not shared out to any order (no orders linked, or typed amounts don't add up). */
  unallocated: number;
  /** Typed amounts add up to more than the bill. */
  overAllocated: number;
  /** Some orders have no CBM / kg while others do — those get nothing until it's added. */
  missingMeasure: number;
  /** No order has a CBM / kg, so the bill was split evenly. */
  splitEvenly: boolean;
}

const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** Shares rounded to whole shillings that still add up to exactly `total`. */
const roundShares = (raw: number[], total: number): number[] => {
  const out = raw.map(Math.floor);
  let left = Math.round(total) - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length, left--) out[order[k].i]++;
  return out;
};

/**
 * Share a shipment's bill out to its orders.
 *
 *  1. Typed amounts first.
 *  2. What's left, by CBM (sea) or kg (air) among the other orders.
 *  3. If none of them has a CBM / kg, evenly — and say so.
 */
export const allocateShipment = (sh: Pick<TaxShipment, 'mode' | 'amountKsh' | 'links'>): Allocation => {
  const amount = Math.round(n(sh.amountKsh));
  const measure = (l: ShipmentLink) => n(sh.mode === 'air' ? l.weightKg : l.cbm);
  const fixed = sh.links.filter(l => l.overrideKsh != null && n(l.overrideKsh) >= 0);
  const rest = sh.links.filter(l => !(l.overrideKsh != null && n(l.overrideKsh) >= 0));
  const fixedTotal = fixed.reduce((t, l) => t + Math.round(n(l.overrideKsh)), 0);
  const remaining = Math.max(0, amount - fixedTotal);

  const lines: AllocationLine[] = fixed.map(l => ({ orderKey: l.orderKey, shareKsh: Math.round(n(l.overrideKsh)), basis: 'override' }));
  const measured = rest.filter(l => measure(l) > 0);
  let splitEvenly = false;
  if (rest.length) {
    if (measured.length) {
      const sum = measured.reduce((t, l) => t + measure(l), 0);
      const shares = roundShares(measured.map(l => remaining * measure(l) / sum), remaining);
      measured.forEach((l, i) => lines.push({ orderKey: l.orderKey, shareKsh: shares[i], basis: sh.mode === 'air' ? 'kg' : 'cbm' }));
      rest.filter(l => !(measure(l) > 0)).forEach(l => lines.push({ orderKey: l.orderKey, shareKsh: 0, basis: 'missing' }));
    } else {
      splitEvenly = true;
      const shares = roundShares(rest.map(() => remaining / rest.length), remaining);
      rest.forEach((l, i) => lines.push({ orderKey: l.orderKey, shareKsh: shares[i], basis: 'even' }));
    }
  }
  // Keep the order he linked them in.
  const pos = new Map(sh.links.map((l, i) => [l.orderKey, i]));
  lines.sort((a, b) => (pos.get(a.orderKey) ?? 0) - (pos.get(b.orderKey) ?? 0));
  const allocated = lines.reduce((t, l) => t + l.shareKsh, 0);
  return {
    lines, allocated,
    unallocated: Math.max(0, amount - allocated),
    overAllocated: Math.max(0, fixedTotal - amount),
    missingMeasure: lines.filter(l => l.basis === 'missing').length,
    splitEvenly,
  };
};

/** Does this shipment have its agent invoice and its receipt? A reference typed in or a document attached both count. */
export const shipmentPapers = (sh: TaxShipment, docs: TaxDocument[]) => {
  const mine = docs.filter(d => d.shipmentId === sh.id);
  return {
    invoice: !!(sh.agentInvoiceRef && sh.agentInvoiceRef.trim()) || mine.some(d => d.kind === 'agent_invoice'),
    receipt: !!(sh.receiptRef && sh.receiptRef.trim()) || mine.some(d => d.kind === 'agent_receipt'),
  };
};

/**
 * The shipping cost the order itself records — what its income is worked out
 * from. Shipping-only: the agent's charge. Agent order: the shipping passed
 * through to the client. Stock: none (it sits inside the stock cost).
 * If this differs from the order's share of the agent's bill, one is wrong.
 */
export const orderShippingCostKsh = (o: TaxOrder): number | null =>
  o.type === 'SHIPPING_ONLY' ? n(o.agentChargeKsh) : o.type === 'AGENT' ? n(o.passthroughShippingKsh) : null;

/** Which shipments each order is on — for the orders list. */
export const shipmentsByOrder = (shipments: TaxShipment[]): Map<string, TaxShipment[]> => {
  const out = new Map<string, TaxShipment[]>();
  for (const sh of shipments) for (const l of sh.links) out.set(l.orderKey, [...(out.get(l.orderKey) || []), sh]);
  return out;
};
