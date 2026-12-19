import type { TaxExpense, TaxOrderRow } from './taxEngine';

/**
 * Demo records for the tax tracker (build spec §7). Made-up numbers only — no
 * real client, statement or PIN. Used by scripts/verify/test-tax-engine.mjs and
 * for previewing the Tax tab; never written to the live database.
 */
export const DEMO_ORDER_ROWS: TaxOrderRow[] = [
  {
    id: 'demo-agent-machine', date: '2026-11-04', clientName: 'Demo Client A', type: 'AGENT',
    description: 'Laser marking machine — bought on 1688 at cost, client sees the real price',
    status: 'paid_in_full', itemCostKsh: 1_000_000, passthroughShippingKsh: 0,
    serviceFeeKsh: 10_000, personalFeeKsh: 0,
  },
  {
    id: 'demo-stock-pegboards', date: '2026-12-19', clientName: 'Demo Client B', type: 'STOCK',
    description: 'Pegboard 232×41, air freight — deposit 30,000, balance 30,000 on arrival',
    status: 'deposit_paid', salePriceKsh: 30_000, qty: 2, unitLandedCostKsh: 11_740,
    etimsInvoiceNo: 'DEMO-0001', etimsAmountKsh: 60_000, etimsIssuedAt: '2026-12-19',
  },
  {
    id: 'demo-shipping-fabric', date: '2026-10-15', clientName: 'Demo Client C', type: 'SHIPPING_ONLY',
    description: 'Fabric rolls, 3 CBM by sea — agent rate 67,000/CBM, client charged 80,000/CBM',
    status: 'delivered', clientChargeKsh: 240_000, agentChargeKsh: 201_000,
  },
];

export const DEMO_EXPENSES: TaxExpense[] = [
  { id: 'demo-rent', date: '2026-11-01', amountKsh: 15_000, channel: 'bank_kes', category: 'shop_rent',
    description: 'Shop rent — landlord issued eTIMS with my PIN', orderKey: null,
    hasEtimsWithMyPin: true, isImportWithCustomsRecord: false, tag: 'business' },
  { id: 'demo-airtime', date: '2026-11-10', amountKsh: 3_000, channel: 'mpesa_personal', category: 'internet_airtime',
    description: 'Airtime and data — no eTIMS', orderKey: null,
    hasEtimsWithMyPin: false, isImportWithCustomsRecord: false, tag: 'business' },
  { id: 'demo-packaging', date: '2026-12-02', amountKsh: 2_500, channel: 'till', category: 'packaging',
    description: 'Bubble wrap and tape — receipt only', orderKey: null,
    hasEtimsWithMyPin: false, isImportWithCustomsRecord: false, tag: 'business' },
  { id: 'demo-pegboard-freight', date: '2026-12-05', amountKsh: 23_480, channel: 'bank_usd', category: 'freight_clearance',
    description: 'Pegboard goods + air freight — already inside the landed cost', orderKey: 'man:demo-stock-pegboards',
    hasEtimsWithMyPin: false, isImportWithCustomsRecord: false, tag: 'business' },
  { id: 'demo-owner-pay', date: '2026-12-15', amountKsh: 50_000, channel: 'bank_kes', category: 'other',
    description: 'Salary to my personal account — drawings, not deductible', orderKey: null,
    hasEtimsWithMyPin: false, isImportWithCustomsRecord: false, tag: 'owner_pay' },
];
