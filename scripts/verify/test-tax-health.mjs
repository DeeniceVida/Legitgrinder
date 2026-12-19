/**
 * Records health (build spec §5.3): each check fires on the case it is for,
 * and stays quiet on the cases next to it. Pure — touches nothing.
 *
 * Bundle first (same bundle as test-tax-engine.mjs):
 *   npx esbuild scripts/verify/tax-entry.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/taxEngine.built.mjs
 *   node scripts/verify/test-tax-health.mjs
 */
import {
  DEFAULT_TAX_SETTINGS as S, orderFromRow, orderFromInvoice, applyRow, recordsHealth, docHealth,
  DEMO_ORDER_ROWS, DEMO_EXPENSES, DEMO_DOCUMENTS,
} from './taxEngine.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok, got) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what, got === undefined ? '' : `→ got ${JSON.stringify(got)}`); }
};
const flag = (flags, id) => flags.find(f => f.id === id);
const keys = (flags, id) => flag(flags, id).items.map(i => i.ref.key || i.ref.id);

const orders = DEMO_ORDER_ROWS.map(orderFromRow);
const H = recordsHealth(orders, DEMO_EXPENSES, DEMO_DOCUMENTS, S, 2026);

check('every §5.3 check is present', ['no_etims', 'etims_full_amount', 'missing_docs', 'import_no_customs',
  'expense_unverified', 'untagged', 'cancelled_no_credit_note', 'missing_cost'].every(id => flag(H, id)));

// eTIMS
check('pegboards (dated on the eTIMS day, with an eTIMS no.) are not flagged',
  !keys(H, 'no_etims').includes('man:demo-stock-pegboards'));
check('sales before eTIMS registration are not flagged for eTIMS',
  !keys(H, 'no_etims').includes('man:demo-agent-machine') && !keys(H, 'no_etims').includes('man:demo-shipping-fabric'));
{
  const late = orderFromRow({ id: 'late', date: '2026-12-22', type: 'STOCK', status: 'paid_in_full', salePriceKsh: 5000 });
  const h = recordsHealth([late], [], [], S, 2026);
  check('a sale after registration with no eTIMS is flagged', keys(h, 'no_etims').includes('man:late'));
  check('…and says what the invoice should be for', /5,000/.test(flag(h, 'no_etims').items[0].detail), flag(h, 'no_etims').items[0].detail);
  const cancelledLate = applyRow(late, { id: 'late', status: 'cancelled' });
  check('a cancelled sale needs no eTIMS', recordsHealth([cancelledLate], [], [], S, 2026)[0].items.length === 0);
}
{
  const machine = orders.find(o => o.key === 'man:demo-agent-machine');
  const full = applyRow(machine, { id: 'demo-agent-machine', etimsInvoiceNo: 'X', etimsAmountKsh: 1_010_000 });
  const feeOnly = applyRow(machine, { id: 'demo-agent-machine', etimsInvoiceNo: 'X', etimsAmountKsh: 10_000 });
  check('agent eTIMS for the full amount is flagged', recordsHealth([full], [], [], S, 2026)
    .find(f => f.id === 'etims_full_amount').items.length === 1);
  check('agent eTIMS for the fee only is fine', recordsHealth([feeOnly], [], [], S, 2026)
    .find(f => f.id === 'etims_full_amount').items.length === 0);
  check('with pass-through OFF the full amount is correct, not a warning',
    recordsHealth([full], [], [], { ...S, treatDisbursementsAsPassThrough: false }, 2026)
      .find(f => f.id === 'etims_full_amount').items.length === 0);
}

// Paperwork
{
  const machine = orders.find(o => o.key === 'man:demo-agent-machine');
  const h = docHealth(machine, DEMO_DOCUMENTS);
  check('machine order: has 2 of 3 documents', h.have === 2 && h.required === 3, h);
  check('machine order: missing the proof of payment', h.missing.length === 1 && /proof/i.test(h.missing[0]), h.missing);
  const withProof = docHealth(machine, [...DEMO_DOCUMENTS,
    { id: 'p', orderKey: machine.key, kind: 'card_or_bank_proof', uploadedAt: '' }]);
  check('adding proof of payment completes it', withProof.missing.length === 0);
  const fromInvoice = orderFromInvoice({ id: 'i', invoiceNumber: 'LG1', clientName: 'X', productName: 'Y',
    isPaid: true, paymentStatus: 'Paid', totalKES: 30000, createdAt: '2026-05-01T10:00:00Z',
    deliveryNote: 'Sold off the shelf — paid outside the website.' }, [], S);
  check('an invoice made in the dashboard counts as the client invoice', docHealth(fromInvoice, []).missing.length === 0);
  const fabric = orders.find(o => o.key === 'man:demo-shipping-fabric');
  check('shipping-only accepts an agent eTIMS OR a supplier receipt',
    docHealth(fabric, [{ id: 'c', orderKey: fabric.key, kind: 'client_invoice', uploadedAt: '' },
      { id: 'a', orderKey: fabric.key, kind: 'supplier_receipt', uploadedAt: '' }]).missing.length === 0);
  check('a document on one order does not count for another',
    docHealth(fabric, DEMO_DOCUMENTS).missing.length === 2, docHealth(fabric, DEMO_DOCUMENTS));
  check('cancelled orders are not asked for paperwork', !keys(H, 'missing_docs').includes('man:demo-cancelled-monitor'));
}

// Imports / customs
check('agent import with no customs record and no agent eTIMS is flagged', keys(H, 'import_no_customs').includes('man:demo-agent-machine'));
check('stock sales are not flagged per sale (the import belongs to the purchase)', !keys(H, 'import_no_customs').includes('man:demo-stock-pegboards'));
check('pegboard freight expense with no customs record is flagged', keys(H, 'import_no_customs').includes('demo-pegboard-freight'));
{
  const machine = orders.find(o => o.key === 'man:demo-agent-machine');
  const cleared = applyRow(machine, { id: 'demo-agent-machine', customsUnderMyPin: true });
  check('cleared under his PIN → not flagged',
    recordsHealth([cleared], [], [], S, 2026).find(f => f.id === 'import_no_customs').items.length === 0);
  const withAgentEtims = recordsHealth([machine], [], [{ id: 'x', orderKey: machine.key, kind: 'agent_etims_invoice', uploadedAt: '' }], S, 2026);
  check('an agent eTIMS invoice clears the import flag', withAgentEtims.find(f => f.id === 'import_no_customs').items.length === 0);
}

// Expenses
check('unverified overheads are listed: airtime and packaging',
  JSON.stringify(keys(H, 'expense_unverified').sort()) === JSON.stringify(['demo-airtime', 'demo-packaging']), keys(H, 'expense_unverified'));
check("owner's pay is never listed as an expense to fix", !keys(H, 'expense_unverified').includes('demo-owner-pay'));

// Credit notes
check('cancelled order with eTIMS and no credit note is flagged', keys(H, 'cancelled_no_credit_note').includes('man:demo-cancelled-monitor'));
check('a credit note clears it', recordsHealth(orders, DEMO_EXPENSES,
  [...DEMO_DOCUMENTS, { id: 'cn', orderKey: 'man:demo-cancelled-monitor', kind: 'credit_note', uploadedAt: '' }], S, 2026)
  .find(f => f.id === 'cancelled_no_credit_note').items.length === 0);

// Cost / fee
{
  const noCost = orderFromRow({ id: 'nc', date: '2026-06-01', type: 'STOCK', status: 'paid_in_full', salePriceKsh: 9000 });
  const noFee = orderFromRow({ id: 'nf', date: '2026-06-01', type: 'AGENT', status: 'paid_in_full', itemCostKsh: 9000 });
  const h = recordsHealth([noCost, noFee, ...orders], [], [], S, 2026);
  check('stock sale with no cost and agent order with no fee are both listed',
    keys(h, 'missing_cost').includes('man:nc') && keys(h, 'missing_cost').includes('man:nf'), keys(h, 'missing_cost'));
  check('complete orders are not listed', !keys(h, 'missing_cost').includes('man:demo-stock-pegboards'));
}

// Untagged transactions wait on Phase 3
check('untagged-payments check says it waits on statement import', !!flag(H, 'untagged').pending);
check('another year is checked on its own', recordsHealth(orders, DEMO_EXPENSES, DEMO_DOCUMENTS, S, 2025)
  .every(f => f.items.length === 0));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
