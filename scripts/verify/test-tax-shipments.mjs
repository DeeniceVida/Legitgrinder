/**
 * Shipments (paperwork change request §2.2): sharing the agent's bill out to
 * orders by CBM / kg with typed amounts allowed, and the Records health checks
 * on shipment paperwork. Pure — touches nothing.
 *
 * Bundle first (same bundle as the other tax tests):
 *   npx esbuild scripts/verify/tax-entry.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/taxEngine.built.mjs
 *   node scripts/verify/test-tax-shipments.mjs
 */
import {
  DEFAULT_TAX_SETTINGS as S, allocateShipment, shipmentPapers, shipmentsByOrder, orderShippingCostKsh, recordsHealth, headlineCount,
  orderFromRow, DEMO_ORDER_ROWS, DEMO_SHIPMENTS,
} from './taxEngine.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok, got) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what, got === undefined ? '' : `→ got ${JSON.stringify(got)}`); }
};
const share = (a, k) => a.lines.find(l => l.orderKey === k)?.shareKsh;
const sea = (links, amountKsh = 67_000) => ({ mode: 'sea', amountKsh, links });

// --- sharing the bill ------------------------------------------------------------
{
  const a = allocateShipment(sea([{ orderKey: 'a', cbm: 2 }, { orderKey: 'b', cbm: 1 }], 90_000));
  check('sea: shared by CBM (2 : 1 → 60,000 / 30,000)', share(a, 'a') === 60_000 && share(a, 'b') === 30_000 && a.unallocated === 0, a);
  const air = allocateShipment({ mode: 'air', amountKsh: 12_000, links: [{ orderKey: 'a', weightKg: 30, cbm: 9 }, { orderKey: 'b', weightKg: 10 }] });
  check('air: shared by kg, CBM ignored', share(air, 'a') === 9_000 && share(air, 'b') === 3_000 && air.lines[0].basis === 'kg', air);
  const odd = allocateShipment(sea([{ orderKey: 'a', cbm: 1 }, { orderKey: 'b', cbm: 1 }, { orderKey: 'c', cbm: 1 }], 100_000));
  check('whole shillings that still add up exactly (33,334 + 33,333 + 33,333)',
    odd.allocated === 100_000 && odd.lines.every(l => Number.isInteger(l.shareKsh)), odd.lines.map(l => l.shareKsh));
  const typed = allocateShipment(sea([{ orderKey: 'a', cbm: 1, overrideKsh: 10_000 }, { orderKey: 'b', cbm: 1 }, { orderKey: 'c', cbm: 3 }], 90_000));
  check('a typed amount is taken first, the rest by CBM', share(typed, 'a') === 10_000 && share(typed, 'b') === 20_000
    && share(typed, 'c') === 60_000 && typed.lines[0].basis === 'override', typed.lines);
  check('the orders stay in the order he linked them', typed.lines.map(l => l.orderKey).join() === 'a,b,c');
  const even = allocateShipment(sea([{ orderKey: 'a' }, { orderKey: 'b' }], 50_000));
  check('no CBM on any order → split evenly, and it says so', even.splitEvenly && share(even, 'a') === 25_000 && even.lines[0].basis === 'even');
  const gap = allocateShipment(sea([{ orderKey: 'a', cbm: 2 }, { orderKey: 'b' }], 40_000));
  check('one order missing its CBM gets nothing until it is added', share(gap, 'a') === 40_000 && share(gap, 'b') === 0
    && gap.missingMeasure === 1 && !gap.splitEvenly, gap);
  const none = allocateShipment(sea([], 40_000));
  check('no orders linked → the whole bill is unallocated', none.unallocated === 40_000 && none.allocated === 0);
  const over = allocateShipment(sea([{ orderKey: 'a', overrideKsh: 30_000 }, { orderKey: 'b', overrideKsh: 20_000 }], 40_000));
  check('typed amounts over the bill are reported', over.overAllocated === 10_000 && over.unallocated === 0, over);
  const zero = allocateShipment(sea([{ orderKey: 'a', cbm: 1, overrideKsh: 0 }, { orderKey: 'b', cbm: 1 }], 40_000));
  check('a typed 0 means nothing for that order, not "use CBM"', share(zero, 'a') === 0 && share(zero, 'b') === 40_000);
}

// --- paperwork -------------------------------------------------------------------
{
  const [seaShip, airShip] = DEMO_SHIPMENTS;
  check('a typed agent invoice reference counts, no receipt yet', JSON.stringify(shipmentPapers(seaShip, [])) === '{"invoice":true,"receipt":false}');
  check('an attached receipt counts as the receipt',
    shipmentPapers(seaShip, [{ id: 'r', shipmentId: seaShip.id, kind: 'agent_receipt', uploadedAt: '' }]).receipt);
  check('a receipt on another shipment does not', !shipmentPapers(seaShip, [{ id: 'r', shipmentId: 'other', kind: 'agent_receipt', uploadedAt: '' }]).receipt);
  check('the air shipment has both', shipmentPapers(airShip, []).invoice && shipmentPapers(airShip, []).receipt);

  const orders = DEMO_ORDER_ROWS.map(orderFromRow);
  const H = recordsHealth(orders, [], [], S, 2026, [], DEMO_SHIPMENTS);
  const f = H.find(x => x.id === 'shipment_papers');
  check('Records health lists the sea shipment with no receipt, as important',
    f.severity === 'important' && f.items.length === 1 && f.items[0].ref.id === 'demo-ship-sea' && /receipt/.test(f.items[0].detail), f.items);
  const without = recordsHealth(orders, [], [], S, 2026, [], []);
  check('…and it counts in the headline', headlineCount(H) === headlineCount(without) + 1);
  const et = H.find(x => x.id === 'agent_etims');
  check("agent eTIMS with his PIN is only a nice-to-have, listed for the sea shipment",
    et.severity === 'optional' && et.items.some(i => i.ref.id === 'demo-ship-sea') && !et.items.some(i => i.ref.id === 'demo-ship-air'));
  check('another year is checked on its own', recordsHealth(orders, [], [], S, 2025, [], DEMO_SHIPMENTS)
    .find(x => x.id === 'shipment_papers').items.length === 0);

  const by = shipmentsByOrder(DEMO_SHIPMENTS);
  check('each order knows its shipment', by.get('man:demo-agent-machine')?.[0].id === 'demo-ship-sea'
    && by.get('man:demo-stock-pegboards')?.[0].id === 'demo-ship-air');
  const fabric = orders.find(o => o.key === 'man:demo-shipping-fabric');
  check("the shipping cost the order records: shipping-only = the agent's charge, stock = none", orderShippingCostKsh(fabric) === 201_000
    && orderShippingCostKsh(orders.find(o => o.type === 'STOCK')) === null);
  const demoSea = allocateShipment(DEMO_SHIPMENTS[0]);
  check('demo sea bill 234,500 for 3.5 CBM: fabric 3 CBM → 201,000, machine 0.5 → 33,500',
    share(demoSea, 'man:demo-shipping-fabric') === 201_000 && share(demoSea, 'man:demo-agent-machine') === 33_500, demoSea.lines);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
