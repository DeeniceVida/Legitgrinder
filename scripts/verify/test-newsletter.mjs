/**
 * Newsletter sign-up, against the live database on the public key.
 * Uses one address of its own and deletes only that row afterwards.
 *   node scripts/verify/test-newsletter.mjs
 */
import fs from 'node:fs';
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).filter(l => l.includes('='))
  .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]; }));
const base = env.VITE_SUPABASE_URL + '/rest/v1/';
const call = (key, path, method = 'GET', body, extra = {}) => fetch(base + path, {
  method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000),
  headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', ...extra },
});
const anon = env.VITE_SUPABASE_ANON_KEY, svc = env.SUPABASE_SERVICE_ROLE_KEY;
const email = `newsletter-check-${Date.now()}@example.com`;
const row = `newsletter_subscribers?email=eq.${encodeURIComponent(email)}`;
const rows = async () => (await call(svc, row + '&select=*')).json();
const join = e => call(anon, 'rpc/join_newsletter', 'POST', { p_email: e, p_source: 'test' });
let bad = 0;
const check = (name, ok, info = '') => { if (!ok) bad++; console.log(ok ? 'PASS' : 'FAIL', name, info); };
try {
  let r = await join('  ' + email.toUpperCase() + ' ');
  check('visitor can join', r.ok, r.ok ? '' : `${r.status} ${await r.text()}`);
  let d = await rows();
  check('saved once, tidied to lower case', d.length === 1 && d[0].email === email);
  r = await join(email); d = await rows();
  check('joining twice is fine and adds nothing', r.ok && d.length === 1);
  r = await join('not-an-email'); check('bad address refused', !r.ok, r.status);
  r = await call(anon, 'newsletter_subscribers?select=email');
  const seen = r.ok ? await r.json() : [];
  check('visitor cannot read the list', !seen.length, r.status);
  r = await call(anon, 'newsletter_subscribers', 'POST', { email: 'x-' + email });
  check('visitor cannot write to the table directly', !r.ok, r.status);
  await call(svc, row, 'PATCH', { unsubscribed_at: new Date().toISOString() });
  await join(email); d = await rows();
  check('someone who left can join again', d.length === 1 && d[0].unsubscribed_at === null);
} finally {
  await call(svc, row, 'DELETE');
  check('test address removed', (await rows()).length === 0);
}
const n = await call(svc, 'newsletter_subscribers?select=id', 'GET', null, { Prefer: 'count=exact' });
console.log('real subscribers now:', n.headers.get('content-range'));
process.exitCode = bad ? 1 : 0;
