/**
 * /api/send-email lockdown — run against a FAKE Supabase and a FAKE Resend.
 * No network, nothing is emailed.
 *
 * Checks that:
 *   - a signed-in admin can still send anything, PDF included (dashboard);
 *   - a non-admin token, or no token with a free-form body, is refused (the hole);
 *   - a public receipt request is built ONLY from the stored record: stored
 *     email, name and amounts; the caller's own to/amounts/pay details/PDF ignored;
 *   - refusals from the database (wrong reference, already sent, no email) send nothing;
 *   - links point at the site that served the function, never one the caller names.
 *
 * Bundle first:
 *   npx esbuild functions/api/send-email.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/sendEmailFn.built.mjs
 *   node scripts/verify/test-send-email-fn.mjs
 */
const { handleSendEmail } = await import('./sendEmailFn.built.mjs');
let pass = 0, fail = 0;
const check = (what, ok, got) => { if (ok) { pass++; console.log('PASS ', what); } else { fail++; console.log('FAIL ', what, got === undefined ? '' : JSON.stringify(got).slice(0, 400)); } };

// ── the fake database: one invoice, one group order ──
const claimed = new Set();
const INVOICE = { number: 'LG100050', ref: 'T123456789', email: 'real.customer@example.com', clientName: 'Real Customer', productName: 'iPhone 15 Pro', quantity: 1, currency: 'KES', totalKES: 150000, amountPaidKES: 50000 };
const GROUP = { number: 'GRP-ABC123', ref: 'T987654321', email: 'group.buyer@example.com', clientName: 'Group Buyer', productName: 'Canvas Tote · Black', quantity: 2, currency: 'KES', totalKES: 14000, amountPaidKES: 14000 };
const NO_EMAIL = { number: 'LG100051', ref: 'T555555555', email: null, clientName: 'No Mail', productName: 'Thing', quantity: 1, currency: 'KES', totalKES: 1000, amountPaidKES: 1000 };

// mirrors claim_receipt_email in secure_customer_emails.sql
const claim = ({ p_source, p_number, p_reference }) => {
  const ref = String(p_reference || '').trim().toLowerCase();
  const no = String(p_number || '').trim().toLowerCase();
  if (ref.length < 6 || !no) return { ok: false, error: 'missing' };
  if (!['invoice', 'group'].includes(p_source)) return { ok: false, error: 'bad_source' };
  const rec = [INVOICE, GROUP, NO_EMAIL].find(r =>
    r.number.toLowerCase() === no && r.ref.toLowerCase() === ref && (p_source === 'group') === r.number.startsWith('GRP'));
  if (!rec) return { ok: false, error: 'no_match' };
  if (!rec.email) return { ok: false, error: 'no_email' };
  if (claimed.has(ref)) return { ok: false, error: 'already_sent' };
  claimed.add(ref);
  const { ref: _r, ...rest } = rec;
  return { ok: true, ...rest };
};

const sent = [];
const rpcCalls = [];
let resendFails = false;
const fakeFetch = async (url, init = {}) => {
  url = String(url);
  const auth = new Headers(init.headers).get('Authorization');
  if (url.includes('/auth/v1/user')) {
    if (auth === 'Bearer admin-jwt') return new Response(JSON.stringify({ id: 'u-admin' }));
    if (auth === 'Bearer customer-jwt') return new Response(JSON.stringify({ id: 'u-cust' }));
    return new Response('{}', { status: 401 });
  }
  if (url.includes('/rest/v1/profiles')) return new Response(JSON.stringify([{ role: url.includes('u-admin') ? 'admin' : 'customer' }]));
  if (url.includes('/rest/v1/rpc/claim_receipt_email')) {
    const body = JSON.parse(init.body);
    rpcCalls.push(body);
    return new Response(JSON.stringify(claim(body)));
  }
  if (url.includes('api.resend.com')) {
    if (resendFails) return new Response(JSON.stringify({ message: 'domain not verified' }), { status: 403 });
    sent.push({ body: JSON.parse(init.body), auth });
    return new Response(JSON.stringify({ id: 'email_' + sent.length }));
  }
  throw new Error('unexpected fetch ' + url);
};

const ENV = { RESEND_API_KEY: 're_test' };
const call = async (body, jwt, env = ENV) => {
  const headers = { 'Content-Type': 'application/json' };
  if (jwt) headers.Authorization = `Bearer ${jwt}`;
  const before = sent.length;
  const res = await handleSendEmail(new Request('https://legitgrinder.site/api/send-email', { method: 'POST', headers, body: JSON.stringify(body) }), env, fakeFetch);
  const json = await res.json();
  return { status: res.status, json, mail: sent.length > before ? sent[sent.length - 1].body : null, mails: sent.length - before };
};

const FORGED = {
  to: 'victim@example.com', kind: 'invoice', invoiceNumber: 'LG100050', clientName: 'Victim',
  totalKES: 99999, balanceKES: 99999, payUrl: 'https://evil.example/pay',
  attachment: { filename: 'Invoice.pdf', content: 'JVBERi0xLjQK' },
};

// ── 1. The hole: free-form with no sign-in ──
let r = await call(FORGED);
check('free-form invoice with no sign-in → 401', r.status === 401, r);
check('… and nothing is emailed', r.mails === 0);

r = await call(FORGED, 'customer-jwt');
check('free-form with a signed-in NON-admin → 401', r.status === 401, r);
check('… nothing emailed', r.mails === 0);

r = await call(FORGED, 'garbage-token');
check('free-form with a bad token → 401', r.status === 401, r);

r = await call({ ...FORGED, source: 'invoice', number: INVOICE.number, reference: INVOICE.ref }, 'customer-jwt');
check('non-admin token + a valid receipt request is still refused (no fall-through)', r.status === 401 && r.mails === 0, r);
check('… and it did not burn the real receipt', !claimed.has(INVOICE.ref.toLowerCase()));

// ── 2. Admin path keeps working, PDF included ──
r = await call(FORGED, 'admin-jwt');
check('admin free-form → 200', r.status === 200 && r.json.success, r);
check('admin: goes to the address given', r.mail?.to?.[0] === 'victim@example.com', r.mail?.to);
check('admin: PDF attached', r.mail?.attachments?.[0]?.filename === 'Invoice.pdf');
check('admin: subject says invoice', /Your Invoice · LG100050/.test(r.mail?.subject || ''), r.mail?.subject);

r = await call({ kind: 'receipt', clientName: 'x', totalKES: 1 }, 'admin-jwt');
check('admin with no recipient → 400', r.status === 400 && r.mails === 0, r);

// ── 3. Public receipt: built from the stored record only ──
r = await call({ ...FORGED, kind: 'receipt', source: 'invoice', number: INVOICE.number, reference: INVOICE.ref });
check('public receipt with matching reference → 200', r.status === 200 && r.json.success, r);
check('public: sent to the STORED email, not the one in the body', r.mail?.to?.length === 1 && r.mail.to[0] === INVOICE.email, r.mail?.to);
check('public: reply does not echo the stored address', !JSON.stringify(r.json).includes(INVOICE.email), r.json);
check('public: no PDF, even though the body carried one', !r.mail?.attachments, r.mail?.attachments);
check('public: always a receipt (subject)', /^Payment Receipt · LG100050/.test(r.mail?.subject || ''), r.mail?.subject);
check('public: stored name, not the forged one', r.mail?.html.includes('Hi Real Customer') && !r.mail?.html.includes('Victim'));
check('public: stored total 150,000 shown', r.mail?.html.includes('KES 150,000'));
check('public: stored paid 50,000 and balance 100,000', r.mail?.html.includes('KES 50,000') && r.mail?.html.includes('KES 100,000'));
check('public: forged 99,999 nowhere', !r.mail?.html.includes('99,999'));
check('public: forged pay link nowhere', !r.mail?.html.includes('evil.example'));
check('public: pay-balance link is on the serving site', r.mail?.html.includes('https://legitgrinder.site/pay/LG100050'));
check('public: track link is on the serving site', r.mail?.html.includes('https://legitgrinder.site/tracking?id=LG100050'));
check('public: the official Paybill is shown (balance due)', r.mail?.html.includes('542542'));
check('public: database asked with exactly source/number/reference', JSON.stringify(rpcCalls.at(-1)) === JSON.stringify({ p_source: 'invoice', p_number: 'LG100050', p_reference: 'T123456789' }), rpcCalls.at(-1));

r = await call({ source: 'invoice', number: INVOICE.number, reference: INVOICE.ref });
check('same payment again → 409 already sent', r.status === 409 && r.json.code === 'already_sent', r);
check('… nothing emailed the second time', r.mails === 0);

// ── 4. Refusals ──
r = await call({ source: 'invoice', number: INVOICE.number, reference: 'T000000000' });
check('wrong reference for that order → 403', r.status === 403 && r.mails === 0, r);
r = await call({ source: 'invoice', number: GROUP.number, reference: GROUP.ref });
check('group order asked as an invoice → 403', r.status === 403 && r.mails === 0, r);
r = await call({ source: 'invoice', number: 'LG100050', reference: 'abc' });
check('too-short reference → 400', r.status === 400 && r.json.code === 'missing', r);
r = await call({ source: 'staff', number: 'LG100050', reference: 'T123456789' });
check('unknown source → 400', r.status === 400 && r.json.code === 'bad_source', r);
r = await call({ source: 'invoice', number: NO_EMAIL.number, reference: NO_EMAIL.ref });
check('order with no email → 422, nothing sent', r.status === 422 && r.mails === 0, r);
r = await call({ to: 'x@y.com', kind: 'receipt', invoiceNumber: 'LG1', totalKES: 5 });
check('body with neither token nor receipt request → 401', r.status === 401 && r.mails === 0, r);

// ── 5. Group buy: fully paid, two units ──
r = await call({ source: 'group', number: GROUP.number, reference: GROUP.ref });
check('group receipt → 200', r.status === 200, r);
check('group: stored email', r.mail?.to?.[0] === GROUP.email, r.mail?.to);
check('group: line adds up to the stored total (not total × units)', r.mail?.html.includes('KES 14,000') && !r.mail?.html.includes('KES 28,000'));
check('group: fully paid → no pay button or Paybill box', !r.mail?.html.includes('/group/pay/') && !r.mail?.html.includes('542542'));
check('group: no tracking link', !r.mail?.html.includes('/tracking?id='));

// ── 6. Odd inputs ──
r = await call({ source: 'invoice', number: '<script>', reference: 'T123456789' });
check('script in the number → refused, nothing sent', r.status === 403 && r.mails === 0, r);
r = await call({ source: 'invoice', number: 'X'.repeat(500), reference: 'Y'.repeat(500) });
check('very long number/reference trimmed before the lookup', rpcCalls.at(-1).p_number.length <= 80 && rpcCalls.at(-1).p_reference.length <= 120, rpcCalls.at(-1));
r = await call({ source: 'invoice', number: INVOICE.number, reference: INVOICE.ref }, undefined, {});
check('no RESEND_API_KEY → 500, no lookup made', r.status === 500, r);

resendFails = true;
r = await call(FORGED, 'admin-jwt');
check('Resend refuses → 502 with its message', r.status === 502 && /domain not verified/.test(r.json.error), r);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
