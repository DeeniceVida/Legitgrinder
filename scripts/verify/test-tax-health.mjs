/**
 * Records health (build spec §5.3 + the paperwork change request): each check
 * fires on the case it is for, stays quiet on the cases next to it, and has
 * the right severity. Pure — touches nothing.
 *
 * Bundle first (same bundle as test-tax-engine.mjs):
 *   npx esbuild scripts/verify/tax-entry.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/taxEngine.built.mjs
 *   node scripts/verify/test-tax-health.mjs
 */
import {
  DEFAULT_TAX_SETTINGS as S, orderFromRow, orderFromInvoice, applyRow, recordsHealth, docHealth, headlineCount, paidOrderKeys,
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

check('every check is present', ['missing_cost', 'no_payment_record', 'no_etims', 'etims_full_amount', 'cancelled_no_credit_note',
  'income_no_order', 'missing_docs', 'expense_unverified', 'untagged', 'supplier_receipt', 'agent_etims'].every(id => flag(H, id)));
check('customs under his PIN is never asked for', !flag(H, 'import_no_customs')
  && !H.some(f => /customs/i.test(f.title)));
{
  const sev = Object.fromEntries(H.map(f => [f.id, f.severity]));
  check('critical = the checks that change the tax figures',
    ['missing_cost', 'no_payment_record', 'no_etims', 'etims_full_amount', 'cancelled_no_credit_note', 'income_no_order'].every(id => sev[id] === 'critical'), sev);
  check('important = the checks that weaken a cost claim', ['missing_docs', 'expense_unverified', 'untagged'].every(id => sev[id] === 'important'), sev);
  check('optional = supplier receipts and agent eTIMS', sev.supplier_receipt === 'optional' && sev.agent_etims === 'optional', sev);
  const counted = H.filter(f => !f.pending && f.severity !== 'optional').reduce((t, f) => t + f.items.length, 0);
  check('headline counts critical + important only', headlineCount(H) === counted, { headline: headlineCount(H), counted });
  const bare = recordsHealth(orders, DEMO_EXPENSES, [], S, 2026);
  check('nice-to-haves never add to the headline', flag(bare, 'supplier_receipt').items.length === 1
    && headlineCount(bare) === bare.filter(f => !f.pending && f.severity !== 'optional').reduce((t, f) => t + f.items.length, 0));
}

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
  check('agent order needs 2 things: client invoice + proof the client paid', h.required === 2, h);
  check('machine order: has its invoice, missing only the payment proof', h.have === 1 && h.missing.length === 1 && /client paid/i.test(h.missing[0]), h.missing);
  check('a supplier receipt is NOT required for an agent order',
    !docHealth(machine, []).missing.some(m => /supplier/i.test(m)), docHealth(machine, []).missing);
  const uploaded = docHealth(machine, [...DEMO_DOCUMENTS, { id: 'p', orderKey: machine.key, kind: 'client_payment_proof', uploadedAt: '' }]);
  check('uploading proof the client paid completes it', uploaded.missing.length === 0 && uploaded.paid);
  const linked = paidOrderKeys([{ id: 't', date: '2026-11-05', amountKsh: 1_010_000, direction: 'in', channel: 'bank_kes', description: '',
    tag: 'business_income', orderKey: machine.key, fingerprint: 'x' }]);
  check('a Till / bank line linked to the order is proof it was paid', docHealth(machine, DEMO_DOCUMENTS, linked).paid);
  check('an untagged or money-out line is not', !paidOrderKeys([{ id: 't', date: '2026-11-05', amountKsh: 5, direction: 'out', channel: 'till',
    description: '', tag: 'business_expense', orderKey: machine.key, fingerprint: 'x' }]).has(machine.key));

  const inv = { id: 'i', invoiceNumber: 'LG1', clientName: 'X', productName: 'Y', isPaid: true, paymentStatus: 'Paid', totalKES: 30000,
    createdAt: '2026-05-01T10:00:00Z', items: [{ name: 'Item', priceKES: 25000, quantity: 1 }, { name: 'Service fee', priceKES: 5000, quantity: 1 }] };
  const withCode = orderFromInvoice({ ...inv, paystackReference: 'TLK3ABCD12' }, [], S);
  check('an invoice made in the dashboard counts as the client invoice, and its M-Pesa code as the payment',
    docHealth(withCode, []).missing.length === 0, docHealth(withCode, []));
  const noCode = orderFromInvoice(inv, [], S);
  check('…without a code, only the payment proof is missing', docHealth(noCode, []).missing.length === 1 && !docHealth(noCode, []).paid);
  const hp = recordsHealth([noCode, withCode], [], [], S, 2026);
  check('a paid invoice with no code is a critical "no payment record"', keys(hp, 'no_payment_record').join() === 'inv:i'
    && /paste it there/.test(flag(hp, 'no_payment_record').items[0].detail), keys(hp, 'no_payment_record'));
  check('…and NOT also listed as missing paperwork', keys(hp, 'missing_docs').length === 0);

  const sale = orderFromRow({ id: 'sale', date: '2026-06-01', type: 'STOCK', status: 'paid_in_full', salePriceKsh: 30000, unitLandedCostKsh: 11740 });
  check('a stock sale needs only the sale record (the payment)', docHealth(sale, []).required === 1);
  check('…no per-sale supplier or stock paperwork', !recordsHealth([sale], [], [], S, 2026)
    .some(f => f.id !== 'no_payment_record' && f.items.some(i => i.ref.key === 'man:sale')));

  const typedIn = orders.find(o => o.key === 'man:demo-shipping-fabric');
  check('an order typed in by hand with no invoice is "no client invoice" (important)',
    keys(H, 'missing_docs').includes(typedIn.key) && /Client invoice/.test(flag(H, 'missing_docs').items.find(i => i.ref.key === typedIn.key).detail));
  const fromSheet = { ...typedIn, key: 'man:sheet', importId: 'imp1' };
  check('a row from his own invoice sheet counts as having its invoice', !docHealth(fromSheet, []).missing.some(m => /invoice/i.test(m)));
  check('a document on one order does not count for another', docHealth(typedIn, DEMO_DOCUMENTS).missing.length === 2, docHealth(typedIn, DEMO_DOCUMENTS));
  check('cancelled orders are not asked for paperwork', !keys(H, 'missing_docs').includes('man:demo-cancelled-monitor')
    && !keys(H, 'no_payment_record').includes('man:demo-cancelled-monitor'));
  check('supplier receipt is a nice-to-have for agent orders only', keys(H, 'supplier_receipt').join() === 'man:demo-agent-machine' || keys(H, 'supplier_receipt').length === 0, keys(H, 'supplier_receipt'));
}

// Agent eTIMS on freight is optional, never on orders
check('pegboard freight expense with no agent eTIMS is a nice-to-have', keys(H, 'agent_etims').includes('demo-pegboard-freight'));
check('…and agent orders are never asked for customs or agent eTIMS', !keys(H, 'agent_etims').some(k => String(k).startsWith('man:')));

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
  const totalOnly = orderFromInvoice({ id: 't1', invoiceNumber: 'T1', clientName: 'X', isPaid: true, paymentStatus: 'Paid', totalKES: 66900,
    createdAt: '2026-03-02T10:00:00Z', items: [] }, [], S);
  const ht = recordsHealth([totalOnly], [], [], S, 2026);
  check('an invoice with only a total says so, and that it counts as KES 0 income',
    /only the total \(KES 66,900\)/.test(flag(ht, 'missing_cost').items[0].detail), flag(ht, 'missing_cost').items[0].detail);
  const filled = applyRow(totalOnly, { id: 'r', serviceFeeKsh: 5000 });
  check('…and once a fee is filled in it drops off', recordsHealth([filled], [], [], S, 2026).find(f => f.id === 'missing_cost').items.length === 0);
}

// Untagged transactions wait on Phase 3
check('untagged-payments check says it waits on statement import', !!flag(H, 'untagged').pending);
check('another year is checked on its own', recordsHealth(orders, DEMO_EXPENSES, DEMO_DOCUMENTS, S, 2025)
  .every(f => f.items.length === 0));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
