/**
 * The dashboard-only email functions refuse anyone who is not the signed-in
 * admin: order-status-email (Message Agent), group-balance-email (Group Buys
 * tab), notify-restock (back-in-stock waitlist). FAKE Supabase + FAKE Resend.
 *
 * Bundle first:
 *   for f in order-status-email group-balance-email notify-restock; do
 *     npx esbuild functions/api/$f.ts --bundle --format=esm --platform=neutral \
 *       --outfile=scripts/verify/$f.built.mjs; done
 *   node scripts/verify/test-admin-email-fns.mjs
 */
let pass = 0, fail = 0;
const check = (what, ok, got) => { if (ok) { pass++; console.log('PASS ', what); } else { fail++; console.log('FAIL ', what, got === undefined ? '' : JSON.stringify(got).slice(0, 300)); } };

let resendCalls = 0;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const auth = new Headers(init.headers).get('Authorization');
  if (url.includes('/auth/v1/user')) {
    if (auth === 'Bearer admin-jwt') return new Response(JSON.stringify({ id: 'u-admin' }));
    if (auth === 'Bearer customer-jwt') return new Response(JSON.stringify({ id: 'u-cust' }));
    return new Response('{}', { status: 401 });
  }
  if (url.includes('/rest/v1/profiles')) return new Response(JSON.stringify([{ role: url.includes('u-admin') ? 'admin' : 'customer' }]));
  if (url.includes('api.resend.com')) {
    resendCalls++;
    const body = JSON.parse(init.body);
    // batch endpoint takes an array
    return new Response(JSON.stringify(Array.isArray(body) ? { data: body.map((_, i) => ({ id: 'e' + i })) } : { id: 'e1' }));
  }
  throw new Error('unexpected fetch ' + url);
};

const BODIES = {
  'order-status-email': { to: 'client@example.com', intent: 'shipped', clientName: 'Client', invoiceNumber: 'LG100050', productName: 'iPhone', message: 'Your order has shipped.' },
  'group-balance-email': { campaignTitle: 'Tote', recipients: [{ email: 'buyer@example.com', name: 'B', orderCode: 'GRP-ABC123', units: 1, balanceKES: 3000, payUrl: 'https://legitgrinder.site/group/pay/GRP-ABC123' }], payBaseUrl: 'https://legitgrinder.site/group/pay/' },
  'notify-restock': { productName: 'Pegboard', productUrl: 'https://legitgrinder.site/shop?product=1', recipients: ['a@example.com'] },
};

for (const name of Object.keys(BODIES)) {
  const { onRequestPost } = await import(`./${name}.built.mjs`);
  const call = async (jwt) => {
    const headers = { 'Content-Type': 'application/json' };
    if (jwt) headers.Authorization = `Bearer ${jwt}`;
    const before = resendCalls;
    const res = await onRequestPost({ request: new Request(`https://legitgrinder.site/api/${name}`, { method: 'POST', headers, body: JSON.stringify(BODIES[name]) }), env: { RESEND_API_KEY: 're_test' } });
    return { status: res.status, mails: resendCalls - before, json: await res.json().catch(() => null) };
  };
  let r = await call();
  check(`${name}: no sign-in → 401, nothing sent`, r.status === 401 && r.mails === 0, r);
  r = await call('customer-jwt');
  check(`${name}: signed-in non-admin → 401, nothing sent`, r.status === 401 && r.mails === 0, r);
  r = await call('forged');
  check(`${name}: bad token → 401`, r.status === 401 && r.mails === 0, r);
  r = await call('admin-jwt');
  check(`${name}: admin → gets past the gate and sends`, r.status !== 401 && r.mails >= 1, r);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
