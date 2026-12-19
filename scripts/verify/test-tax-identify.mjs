/**
 * "To identify" (paperwork change request §4): which sales don't say who or
 * what, that they leave the paperwork count but stay in income, and what each
 * of his four answers does. Also: an eBook sale is all his income. Pure.
 *
 * Bundle first (same bundle as the other tax tests):
 *   npx esbuild scripts/verify/tax-entry.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/taxEngine.built.mjs
 *   node scripts/verify/test-tax-identify.mjs
 */
import {
  DEFAULT_TAX_SETTINGS as S, orderFromRow, orderFromInvoice, applyRow, summariseYear, recordsHealth, headlineCount,
  identifyReasons, needsIdentifying, isWebsiteOrder, paymentChannel, linkedPaymentKeys, PLACEHOLDER_NAME,
  DEMO_ORDER_ROWS, DEMO_UNCLEAR_ROWS,
} from './taxEngine.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok, got) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what, got === undefined ? '' : `→ got ${JSON.stringify(got)}`); }
};
const inv = (x) => ({
  id: 'i1', invoiceNumber: 'LG1', clientName: 'Jane W', productName: 'Pegboard', items: [], isPaid: true, totalKES: 5_600,
  amountPaidKES: 5_600, buyingPriceKES: 0, shippingFeeKES: 0, logisticsCostKES: 0, serviceFeeKES: 0,
  createdAt: '2026-10-01T09:00:00Z', currency: 'KES', ...x,
});

// --- who / what ------------------------------------------------------------------
{
  for (const n of ['Guest Elite', 'guest', 'Walk-in customer', 'walk in', 'Customer', 'N/A', '-', '']) check(`"${n}" is a placeholder name`, PLACEHOLDER_NAME.test(n) || n === '');
  for (const n of ['Jane Wanjiku', 'Guestimate Ltd', 'Clientele Kenya']) check(`"${n}" is a real name`, !PLACEHOLDER_NAME.test(n));
  const walkin = orderFromInvoice(inv({ clientName: 'Walk-in customer' }), [], S);
  check('a walk-in with no phone or email: who is unclear', identifyReasons(walkin).join() === 'who');
  check('…but a phone number is enough to find them', identifyReasons(orderFromInvoice(inv({ clientName: 'Walk-in customer', clientWhatsapp: '0700000000' }), [], S)).length === 0);
  check('…and so is an email', identifyReasons(orderFromInvoice(inv({ clientName: 'Guest Elite', clientEmail: 'x@example.com' }), [], S)).length === 0);
  check('a real name with nothing written on what was bought: what is unclear',
    identifyReasons(orderFromInvoice(inv({ productName: '' }), [], S)).join() === 'what');
  check('a named order saying what it is: nothing to identify', identifyReasons(orderFromInvoice(inv({}), [], S)).length === 0);
  check('website order: Paystack reference', isWebsiteOrder(orderFromInvoice(inv({ paystackReference: 'T1234567890123' }), [], S)));
  check('a typed M-Pesa code is not a website order', !isWebsiteOrder(orderFromInvoice(inv({ paystackReference: 'UKH7K2G9IO' }), [], S)));
  check('a quote or a cancelled order is never in the list', !needsIdentifying({ ...walkin, status: 'quoted' }) && !needsIdentifying({ ...walkin, status: 'cancelled' }));
  check('the list is per year', needsIdentifying(walkin, 2026) && !needsIdentifying(walkin, 2025));
}

// --- out of the paperwork count, still income --------------------------------------
{
  const base = DEMO_ORDER_ROWS.map(orderFromRow);
  const unclear = DEMO_UNCLEAR_ROWS.map(orderFromRow);
  const all = [...base, ...unclear];
  check('the demo has two sales to identify (a guest checkout, a walk-in with no item)',
    all.filter(o => needsIdentifying(o, 2026)).length === 2, all.filter(o => needsIdentifying(o, 2026)).map(o => o.key));
  const flagged = new Set(recordsHealth(all, [], [], S, 2026).filter(f => f.severity !== 'optional').flatMap(f => f.items.map(i => i.ref.key)));
  check('neither is chased for paperwork (eTIMS aside — every sale after registration needs one)', !flagged.has('man:demo-guest-website') && !flagged.has('man:demo-walkin-unknown'), [...flagged]);
  check('the headline does not grow with them',
    headlineCount(recordsHealth(all, [], [], S, 2026)) === headlineCount(recordsHealth(base, [], [], S, 2026)));
  const y0 = summariseYear(base, [], S, 2026, '2026-12-19'), y1 = summariseYear(all, [], S, 2026, '2026-12-19');
  check('money received still counts: turnover up by 5,600 + 9,450', y1.turnover - y0.turnover === 15_050, y1.turnover - y0.turnover);
  const noCost = orderFromRow({ ...DEMO_UNCLEAR_ROWS[1], id: 'x', unitLandedCostKsh: null });
  const mc = recordsHealth([...base, noCost], [], [], S, 2026).find(f => f.id === 'missing_cost');
  check('a missing cost is still flagged — it changes the tax, whoever bought it', mc.items.some(i => i.ref.key === 'man:x'));
}

// --- his four answers ---------------------------------------------------------------
{
  const walk = orderFromRow(DEMO_UNCLEAR_ROWS[1]);
  const answer = (patch) => applyRow(walk, { id: 'demo-walkin-unknown', ...patch });
  const described = answer({ identifyStatus: 'described', description: 'Pegboard 60×30 white' });
  check('described: leaves the list, stays in income', !needsIdentifying(described) && !described.excluded && described.description === 'Pegboard 60×30 white');
  for (const st of ['personal', 'refund', 'linked']) {
    const o = answer({ identifyStatus: st, linkedOrderKey: st === 'linked' ? 'man:demo-stock-pegboards' : null });
    check(`${st}: leaves the list and every total`, !needsIdentifying(o) && o.excluded);
  }
  const guest = orderFromRow(DEMO_UNCLEAR_ROWS[0]);
  const linked = applyRow(guest, { id: 'demo-guest-website', identifyStatus: 'linked', linkedOrderKey: 'man:demo-stock-pegboards' });
  check("linked: the other order gets this sale's payment code as proof it was paid",
    linkedPaymentKeys([linked]).has('man:demo-stock-pegboards'));
  check('payment channel: website (Paystack) with its reference', paymentChannel(guest) === 'Website (Paystack) · T9990000000001');
  check('payment channel: a Till line linked to it wins', paymentChannel(guest, [{ id: 't', orderKey: guest.key, direction: 'in', channel: 'till', reference: 'SKA12' }]) === 'Till · SKA12');
  check('payment channel: nothing recorded', paymentChannel(walk) === 'No payment code');
}

// --- eBooks -------------------------------------------------------------------------
{
  const book = orderFromInvoice(inv({ productName: 'eBook: The Importer’s Companion', totalKES: 350, paystackReference: 'T1234567890123' }), [], S);
  const y = summariseYear([book], [], S, 2026, '2026-12-19');
  check('an eBook sale is all his income (was KES 0)', y.turnover === 350 && y.agentIncome === 350, { t: y.turnover, a: y.agentIncome });
  const H = recordsHealth([book], [], [], S, 2026);
  check('…with nothing missing: no cost to find, no supplier receipt to chase',
    H.find(f => f.id === 'missing_cost').items.length === 0 && H.find(f => f.id === 'supplier_receipt').items.length === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
