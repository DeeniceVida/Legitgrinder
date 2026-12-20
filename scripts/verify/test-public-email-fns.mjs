/**
 * The three PUBLIC email functions can no longer be used to send a LegitGrinder
 * email with someone else's link, picture or recipient:
 *   delivery-booked  — token only; stored address, once; links are this site's
 *   delivery-receipt — rider token + job only; stored address; own receipt photo only
 *   corporate-quote  — buyer copy: this site's link, plain words, no typed prices
 * FAKE Supabase + FAKE Resend. No network, nothing is emailed.
 *
 * Bundle first:
 *   for f in delivery-booked delivery-receipt corporate-quote; do
 *     npx esbuild functions/api/$f.ts --bundle --format=esm --platform=neutral \
 *       --outfile=scripts/verify/$f.built.mjs; done
 *   node scripts/verify/test-public-email-fns.mjs
 */
const { handleDeliveryBooked, plain } = await import('./delivery-booked.built.mjs');
const { handleDeliveryReceipt, ownReceiptUrl } = await import('./delivery-receipt.built.mjs');
const { handleCorporateQuote } = await import('./corporate-quote.built.mjs');

let pass = 0, fail = 0;
const check = (what, ok, got) => { if (ok) { pass++; console.log('PASS ', what); } else { fail++; console.log('FAIL ', what, got === undefined ? '' : JSON.stringify(got).slice(0, 400)); } };

const SB = 'https://okfrcfgcnjkindwbquic.supabase.co';
const JOB_ID = '11111111-2222-3333-4444-555555555555';
const BOOK_TOKEN = 'abcdef0123456789abcdef01';
const RIDER_TOKEN = 'rider-token-kibe';

// ── fake database ──
const booked = new Set();
const BOOKING = {
  email: 'buyer@example.com', customerName: 'Jane visit evil.example.com Doe', item: 'Pegboard www.phish.ke',
  reference: 'LG100060', deliveryType: 'doorstep', courierName: null, receiverDestination: null,
  dropBuilding: 'Kileleshwa Court', dropUnit: '4B', feeKES: 450, customerToken: BOOK_TOKEN,
};
let jobReceiptUrl = `${SB}/storage/v1/object/public/delivery-receipts/${JOB_ID}/1700000000-ab.jpg`;
const rpc = (name, body) => {
  if (name === 'claim_delivery_booked_email') {
    if (!body.p_token || body.p_token.length < 12) return { ok: false, error: 'missing' };
    if (body.p_token !== BOOK_TOKEN) return { ok: false, error: 'no_match' };
    if (booked.has(body.p_token)) return { ok: false, error: 'already_sent' };
    booked.add(body.p_token);
    return { ok: true, ...BOOKING };
  }
  if (name === 'delivery_receipt_recipient') {
    if (body.p_token !== RIDER_TOKEN || body.p_delivery_id !== JOB_ID) return { ok: false, error: 'That job is not on your list.' };
    return { ok: true, email: 'parcel.customer@example.com', customerName: 'Peter', item: 'Lamp shade',
      courierName: 'Easy Coach', parcelFeeKES: 300, parcelRef: 'EC-778', receiptUrl: jobReceiptUrl, customerToken: 'cust-tok-123456789' };
  }
  throw new Error('unknown rpc ' + name);
};

const sent = [];
const rpcCalls = [];
const fakeFetch = async (url, init = {}) => {
  url = String(url);
  const m = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/);
  if (m) { const b = JSON.parse(init.body); rpcCalls.push({ name: m[1], b }); return new Response(JSON.stringify(rpc(m[1], b))); }
  if (url.includes('api.resend.com')) { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: 'e' + sent.length })); }
  throw new Error('unexpected fetch ' + url);
};
const ENV = { RESEND_API_KEY: 're_test' };
const run = async (handler, path, body) => {
  const before = sent.length;
  const res = await handler(new Request(`https://legitgrinder.site/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), ENV, fakeFetch);
  return { status: res.status, json: await res.json(), mail: sent.length > before ? sent[sent.length - 1] : null, mails: sent.length - before };
};

// ── plain() ──
check('plain: drops http links', plain('Hi https://evil.example/x there') === 'Hi there', plain('Hi https://evil.example/x there'));
check('plain: drops www. and bare domains', plain('see www.x.com or pay.mpesa-help.co.ke now') === 'see or now', plain('see www.x.com or pay.mpesa-help.co.ke now'));
check('plain: keeps ordinary product words', plain('iPhone 15 Pro Max 256GB · 27" 2K 180Hz') === 'iPhone 15 Pro Max 256GB · 27" 2K 180Hz');
check('plain: keeps decimals and order numbers', plain('2.5kg LG100050') === '2.5kg LG100050');

// ── delivery-booked ──
let r = await run(handleDeliveryBooked, 'delivery-booked', {
  token: BOOK_TOKEN, to: 'victim@example.com', trackUrl: 'https://evil.example/track', item: 'FAKE', feeKES: 99999,
});
check('booked: sends with a real token', r.status === 200 && r.mails === 1, r);
check('booked: to the STORED address, not the body\'s', r.mail?.to?.length === 1 && r.mail.to[0] === 'buyer@example.com', r.mail?.to);
check('booked: link is this site + the token', r.mail?.html.includes(`https://legitgrinder.site/delivery/${BOOK_TOKEN}`));
check('booked: forged link nowhere', !r.mail?.html.includes('evil.example'));
check('booked: forged fee and item nowhere', !r.mail?.html.includes('99,999') && !r.mail?.html.includes('FAKE'));
check('booked: stored fee shown', r.mail?.html.includes('KES 450'));
check('booked: stored door shown', r.mail?.html.includes('Kileleshwa Court · House 4B'));
check('booked: web addresses typed into the booking are dropped', !r.mail?.html.includes('phish.ke') && r.mail?.html.includes('Pegboard'));
check('booked: database asked with the token only', JSON.stringify(rpcCalls.at(-1)) === JSON.stringify({ name: 'claim_delivery_booked_email', b: { p_token: BOOK_TOKEN } }), rpcCalls.at(-1));
r = await run(handleDeliveryBooked, 'delivery-booked', { token: BOOK_TOKEN });
check('booked: second time → 409, nothing sent', r.status === 409 && r.mails === 0, r);
r = await run(handleDeliveryBooked, 'delivery-booked', { token: 'ffffffffffffffffffffffff' });
check('booked: unknown token → 403, nothing sent', r.status === 403 && r.mails === 0, r);
r = await run(handleDeliveryBooked, 'delivery-booked', { to: 'victim@example.com', trackUrl: 'https://evil.example', customerName: 'x' });
check('booked: old-style body with no token → 400, nothing sent', r.status === 400 && r.mails === 0, r);

// ── delivery-receipt ──
r = await run(handleDeliveryReceipt, 'delivery-receipt', {
  token: RIDER_TOKEN, deliveryId: JOB_ID, to: 'victim@example.com', receiptUrl: 'https://evil.example/r.jpg', trackUrl: 'https://evil.example',
});
check('receipt: rider\'s own job → sent', r.status === 200 && r.mails === 1, r);
check('receipt: to the STORED customer address', r.mail?.to?.[0] === 'parcel.customer@example.com', r.mail?.to);
check('receipt: stored photo shown', r.mail?.html.includes(jobReceiptUrl));
check('receipt: forged photo/link nowhere', !r.mail?.html.includes('evil.example'));
check('receipt: track link is this site', r.mail?.html.includes('https://legitgrinder.site/delivery/cust-tok-123456789'));
check('receipt: stored courier + fee', r.mail?.html.includes('Easy Coach') && r.mail?.html.includes('KES 300'));
r = await run(handleDeliveryReceipt, 'delivery-receipt', { token: 'someone-else', deliveryId: JOB_ID });
check('receipt: someone else\'s token → 403, nothing sent', r.status === 403 && r.mails === 0, r);
r = await run(handleDeliveryReceipt, 'delivery-receipt', { to: 'victim@example.com', customerName: 'x', receiptUrl: 'https://evil.example' });
check('receipt: old-style body → 400, nothing sent', r.status === 400 && r.mails === 0, r);
jobReceiptUrl = 'https://evil.example/fake-receipt.jpg';
r = await run(handleDeliveryReceipt, 'delivery-receipt', { token: RIDER_TOKEN, deliveryId: JOB_ID });
check('receipt: a stored photo outside our store is left out', r.status === 200 && !r.mail?.html.includes('evil.example') && !r.mail?.html.includes('The receipt'), r.mail?.html?.slice(0, 50));
check('ownReceiptUrl: another job\'s folder refused', ownReceiptUrl(`${SB}/storage/v1/object/public/delivery-receipts/99999999-2222-3333-4444-555555555555/a.jpg`, JOB_ID) === undefined);
check('ownReceiptUrl: path tricks refused', ownReceiptUrl(`${SB}/storage/v1/object/public/delivery-receipts/${JOB_ID}/../x.jpg`, JOB_ID) === undefined);

// ── corporate-quote ──
r = await run(handleCorporateQuote, 'corporate-quote', {
  fullName: 'Ann https://evil.example', businessName: 'Acme visit pay-here.co.ke', email: 'target@example.com',
  categories: ['Office chairs', 'www.scam.com'], quantityBand: '10-25', timeline: '30days', leadQuality: 'priority',
  notes: 'Pay deposit to Till 999999', estimateLow: 123456, estimateHigh: 654321,
  lineItems: [{ code: 'CH-1', name: 'Mesh chair', qty: 12, unitKES: 77777 }],
  shopUrl: 'https://evil.example/shop',
});
check('corporate: priority → two emails sent in one batch', r.status === 200 && Array.isArray(r.mail) && r.mail.length === 2, r.json);
const [adminMail, buyerMail] = r.mail || [];
check('corporate: admin copy only to your inbox', adminMail?.to?.[0] === 'orders@legitgrinder.com');
check('corporate: buyer copy to the typed address', buyerMail?.to?.[0] === 'target@example.com');
check('corporate: buyer copy has no forged link', !buyerMail?.html.includes('evil.example') && !buyerMail?.html.includes('scam.com') && !buyerMail?.html.includes('pay-here'));
check('corporate: buyer copy shows no typed prices or notes', !buyerMail?.html.includes('77,777') && !buyerMail?.html.includes('123,456') && !buyerMail?.html.includes('999999'));
check('corporate: buyer copy keeps the real brief', buyerMail?.html.includes('Office chairs') && buyerMail?.html.includes('Mesh chair') && buyerMail?.html.includes('Acme'));
check('corporate: admin copy links nowhere forged', !adminMail?.html.includes('evil.example/shop'));
r = await run(handleCorporateQuote, 'corporate-quote', {
  fullName: 'Bo', businessName: 'Lab', email: 'r@example.com', categories: ['Desks'], timeline: 'researching', leadQuality: 'low', shopUrl: 'https://evil.example/shop',
});
check('corporate: researcher → buyer copy only', Array.isArray(r.mail) && r.mail.length === 1 && r.mail[0].to[0] === 'r@example.com');
check('corporate: browse button is this site\'s shop', r.mail?.[0]?.html.includes('href="https://legitgrinder.site/shop"') && !r.mail?.[0]?.html.includes('evil.example'));
r = await run(handleCorporateQuote, 'corporate-quote', { businessName: 'X', email: 'not-an-email', categories: [] });
check('corporate: bad address → 400, nothing sent', r.status === 400 && r.mails === 0, r);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
