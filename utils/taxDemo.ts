import type { TaxExpense, TaxOrderRow } from './taxEngine';
import type { TaxDocument } from './taxHealth';
import type { TaxTransaction } from './taxImport';
import type { TaxShipment } from './taxShipments';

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
  {
    id: 'demo-cancelled-monitor', date: '2026-12-19', clientName: 'Demo Client D', type: 'AGENT',
    description: 'Monitor order — client pulled out after the eTIMS invoice was issued',
    status: 'cancelled', itemCostKsh: 40_000, serviceFeeKsh: 4_050,
    etimsInvoiceNo: 'DEMO-0003', etimsAmountKsh: 4_050, etimsIssuedAt: '2026-12-19',
  },
];

export const DEMO_DOCUMENTS: TaxDocument[] = [
  { id: 'demo-doc-1', orderKey: 'man:demo-agent-machine', kind: 'supplier_receipt', filePath: null, fileName: null,
    note: '1688 order confirmation — screenshot kept in WhatsApp', uploadedAt: '2026-11-05T10:00:00Z' },
  { id: 'demo-doc-2', orderKey: 'man:demo-agent-machine', kind: 'client_invoice', filePath: null, fileName: null,
    note: 'Invoice sent to the client on WhatsApp', uploadedAt: '2026-11-04T10:00:00Z' },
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

/** Made-up statement lines, a few tagged and a few not, for previewing the tagging screen. */
const demoTxn = (id: string, o: Partial<TaxTransaction>): TaxTransaction => ({
  id, date: '2026-12-01', amountKsh: 0, direction: 'in', channel: 'till', description: '', reference: null,
  tag: null, orderKey: null, matchMethod: null, fingerprint: id, ...o,
});
export const DEMO_TRANSACTIONS: TaxTransaction[] = [
  demoTxn('demo-t1', { date: '2026-12-19', amountKsh: 30_000, description: 'Payment from 2547xxxxx - DEMO CLIENT B', reference: 'DEMO1AAA' }),
  demoTxn('demo-t2', { date: '2026-11-05', amountKsh: 1_010_000, channel: 'bank_kes', description: 'RTGS FROM DEMO CLIENT A', reference: 'FT-DEMO-2',
    tag: 'business_income', orderKey: 'man:demo-agent-machine', matchMethod: 'manual' }),
  demoTxn('demo-t3', { date: '2026-12-03', amountKsh: 1_000, direction: 'out', description: 'Merchant Payment to DEMO DATA BUNDLES 1122', reference: 'DEMO3CCC' }),
  demoTxn('demo-t4', { date: '2026-12-10', amountKsh: 1_000, direction: 'out', description: 'Merchant Payment to DEMO DATA BUNDLES 3344', reference: 'DEMO4DDD' }),
  demoTxn('demo-t5', { date: '2026-12-15', amountKsh: 50_000, direction: 'out', channel: 'bank_kes', description: 'TRANSFER TO OWN ACCOUNT', tag: 'owner_pay' }),
  demoTxn('demo-t6', { date: '2026-12-12', amountKsh: 8_000, description: 'Payment from 2547xxxxx - DEMO WALK-IN', reference: 'DEMO6FFF', tag: 'business_income' }),
  demoTxn('demo-t7', { date: '2026-11-20', amountKsh: 2_500, direction: 'out', channel: 'mpesa_personal', description: 'Pay Bill to DEMO SUPERMARKET', reference: 'DEMO7GGG', tag: 'personal' }),
];

/** Made-up consignments: one by sea still missing its receipt, one by air complete. */
export const DEMO_SHIPMENTS: TaxShipment[] = [
  {
    id: 'demo-ship-sea', date: '2026-10-10', agent: 'Demo Sea Agent', mode: 'sea', cbm: 3.5, weightKg: null, amountKsh: 234_500,
    agentInvoiceRef: 'DEMO-AG-77', receiptRef: null, agentEtimsWithMyPin: false, notes: 'Fabric rolls + machine, one container share',
    links: [{ orderKey: 'man:demo-shipping-fabric', cbm: 3 }, { orderKey: 'man:demo-agent-machine', cbm: 0.5 }],
  },
  {
    id: 'demo-ship-air', date: '2026-12-08', agent: 'Demo Air Agent', mode: 'air', cbm: null, weightKg: 40, amountKsh: 9_600,
    agentInvoiceRef: 'DEMO-AIR-12', receiptRef: 'DEMO-RCPT-12', agentEtimsWithMyPin: true, notes: null,
    links: [{ orderKey: 'man:demo-stock-pegboards', weightKg: 40 }],
  },
];

/**
 * Made-up sales that don't say who or what — the "To identify" list in the demo.
 * Kept apart from DEMO_ORDER_ROWS so the demo totals the tests check stay put.
 */
export const DEMO_UNCLEAR_ROWS: TaxOrderRow[] = [
  {
    id: 'demo-guest-website', date: '2026-12-10', clientName: 'Guest Elite', type: 'STOCK',
    description: 'Pegboard 60×30 — website checkout', status: 'paid_in_full',
    salePriceKsh: 5_600, qty: 1, unitLandedCostKsh: 2_100, paymentRef: 'T9990000000001',
  },
  {
    id: 'demo-walkin-unknown', date: '2026-11-21', clientName: 'Walk-in customer', type: 'STOCK',
    description: '', status: 'paid_in_full', salePriceKsh: 9_450, qty: 1, unitLandedCostKsh: 4_000,
  },
];
