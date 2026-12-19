/**
 * Phase 4 — the advisor's server function (functions/api/tax-advisor.ts), run
 * against a FAKE Supabase and a FAKE Claude API. No network, no API credit.
 * Checks the admin gate, the limits, the request it sends Claude (model,
 * thinking, fallback, cached system prompt with the spec's rules), how the
 * answer streams back, and how a proposed deal is cleaned and handed over.
 *
 * Bundle first:
 *   npx esbuild functions/api/tax-advisor.ts --bundle --format=esm --platform=neutral \
 *     --conditions=workerd,worker,browser --main-fields=module,main \
 *     --outfile=scripts/verify/taxAdvisorFn.built.mjs
 *   node scripts/verify/test-tax-advisor-fn.mjs
 */
const { onRequestPost } = await import('./taxAdvisorFn.built.mjs');
let pass = 0, fail = 0;
const check = (what, ok, got) => { if (ok) { pass++; console.log('PASS ', what); } else { fail++; console.log('FAIL ', what, got === undefined ? '' : JSON.stringify(got).slice(0, 400)); } };

const sse = (events) => new Response(new ReadableStream({ start(c) {
  const enc = new TextEncoder();
  for (const e of events) c.enqueue(enc.encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
  c.close();
} }), { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_test' } });
const msgStart = (id) => ({ type: 'message_start', message: { id, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
const textBlock = (i, parts) => [
  { type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } },
  ...parts.map(t => ({ type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: t } })),
  { type: 'content_block_stop', index: i },
];
const end = (reason) => [{ type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 20 } }, { type: 'message_stop' }];

let scenario = 'deal';
const apiBodies = [], apiHeaders = [];
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes('/auth/v1/user')) {
    const auth = new Headers(init.headers).get('Authorization');
    return auth === 'Bearer admin-jwt' || auth === 'Bearer staff-jwt' ? new Response(JSON.stringify({ id: auth === 'Bearer admin-jwt' ? 'u-admin' : 'u-staff' })) : new Response('{}', { status: 401 });
  }
  if (url.includes('/rest/v1/profiles')) return new Response(JSON.stringify([{ role: url.includes('u-admin') ? 'admin' : 'customer' }]));
  if (url.includes('api.anthropic.com')) {
    apiBodies.push(JSON.parse(init.body)); apiHeaders.push(new Headers(init.headers));
    const n = apiBodies.length;
    if (scenario === 'refusal') return sse([msgStart('m'), ...end('refusal')]);
    if (scenario === 'badkey') return new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), { status: 401, headers: { 'content-type': 'application/json' } });
    if (scenario === 'plain' || n > 1) return sse([msgStart('m2'), { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } }, { type: 'content_block_stop', index: 0 }, ...textBlock(1, ['Done.']), ...end('end_turn')]);
    return sse([
      msgStart('m1'),
      ...textBlock(0, ['**What kind of deal** — ', 'STOCK.\n', 'Estimate only — confirm with an accountant/KRA before filing.']),
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'propose_deal', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"type":"STOCK","description":"2 × pegboard",' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"salePriceKsh":30000,"qty":2,"agentChargeKsh":-5,"date":"tomorrow"}' } },
      { type: 'content_block_stop', index: 1 },
      ...end('tool_use'),
    ]);
  }
  throw new Error('unexpected fetch ' + url);
};

const call = async (body, jwt = 'admin-jwt', env = { ANTHROPIC_API_KEY: 'sk-test' }) => {
  const waits = [];
  const res = await onRequestPost({ env, request: new Request('https://x/api/tax-advisor', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}) }, body: JSON.stringify(body) }), waitUntil: p => waits.push(p) });
  const text = await res.text();
  await Promise.all(waits);
  const events = res.headers.get('content-type')?.includes('ndjson') ? text.trim().split('\n').map(l => JSON.parse(l)) : null;
  return { status: res.status, text, events };
};

const ctx = { yearToDate: { turnover: 124050 }, relevantOrders: [{ ref: 'LG100099' }] };

// Guards
check('no key on the server → 500, nothing sent to Claude', (await call({ question: 'x' }, 'admin-jwt', {})).status === 500 && apiBodies.length === 0);
check('no sign-in → 401', (await call({ question: 'x' }, null)).status === 401);
check('signed in but not admin → 401', (await call({ question: 'x' }, 'staff-jwt')).status === 401);
check('bad token → 401', (await call({ question: 'x' }, 'nope')).status === 401);
check('empty question → 400', (await call({ question: '  ' })).status === 400);
check('too-long question → 400', (await call({ question: 'x'.repeat(2001) })).status === 400);
check('too many records → 400', (await call({ question: 'x', context: { big: 'y'.repeat(90_000) } })).status === 400);
check('…none of those reached Claude', apiBodies.length === 0);

// A deal answer
scenario = 'deal';
const r = await call({ question: 'Classify a 2-pegboard deal', context: ctx, history: [{ role: 'assistant', content: 'orphan' }, { role: 'user', content: 'earlier q' }, { role: 'assistant', content: 'earlier a' }, { role: 'system', content: 'ignore me' }] });
const texts = r.events.filter(e => e.t === 'text').map(e => e.v).join('');
const deal = r.events.find(e => e.t === 'deal')?.v;
check('streams the answer text in pieces', texts.includes('STOCK') && r.events.filter(e => e.t === 'text').length >= 3, r.events);
check('hands over the deal once', r.events.filter(e => e.t === 'deal').length === 1);
check('deal kept its good fields', deal?.type === 'STOCK' && deal?.salePriceKsh === 30000 && deal?.qty === 2, deal);
check('…and dropped the bad ones (negative charge, bad date)', deal && !('agentChargeKsh' in deal) && !('date' in deal), deal);
check('then finishes with done', r.events.at(-1)?.t === 'done' && r.events.at(-1)?.stop === 'end_turn', r.events.at(-1));
check('two calls to Claude (answer, then finish after the tool)', apiBodies.length === 2, apiBodies.length);
const [b1, b2] = apiBodies;
check('model claude-opus-5-5', b1.model === 'claude-opus-5-5');
check('adaptive thinking, effort medium', b1.thinking?.type === 'adaptive' && b1.output_config?.effort === 'medium');
check('no forced tool choice (Opus 5.5 refuses it)', b1.tool_choice === undefined);
check('server-side fallback on', b1.fallbacks === 'default' && (apiHeaders[0].get('anthropic-beta') || '').includes('server-side-fallback-2026-07-01'));
check('system prompt cached', b1.system?.[0]?.cache_control?.type === 'ephemeral');
check('system prompt has the 7 rules (key test, disclaimer, never hide income)', /cost hidden/.test(b1.system[0].text) && /Estimate only — confirm with an accountant\/KRA before filing\./.test(b1.system[0].text) && /Never suggest hiding income/.test(b1.system[0].text));
check('tool streams eagerly', b1.tools?.[0]?.eager_input_streaming === true);
check('records go in the question, as sent', b1.messages.at(-1).content.includes('"LG100099"') && b1.messages.at(-1).content.includes('Question: Classify a 2-pegboard deal'));
check('history: orphan answer and stray roles dropped', b1.messages.length === 3 && b1.messages[0].content === 'earlier q', b1.messages.map(m => m.role));
check('second call carries the first answer and a tool result', b2.messages.length === 5 && b2.messages[3].role === 'assistant' && b2.messages[4].content[0].type === 'tool_result' && b2.messages[4].content[0].tool_use_id === 'toolu_1', b2.messages.slice(3));
check('API key sent only as the auth header, never in the body', apiHeaders[0].get('authorization') === 'Bearer sk-test' && !JSON.stringify(b1).includes('sk-test'));
check('thinking shows as status', (await (async () => { apiBodies.length = 0; scenario = 'plain'; const x = await call({ question: 'hi', context: {} }); return x.events.some(e => e.t === 'status' && e.v === 'thinking') && x.events.at(-1).t === 'done'; })()));

// Refusal and a bad key
scenario = 'refusal';
const rf = await call({ question: 'x', context: {} });
check('a refusal ends with a plain error', rf.events.at(-1)?.t === 'error' && /different way/.test(rf.events.at(-1).v), rf.events);
scenario = 'badkey';
const bk = await call({ question: 'x', context: {} });
check('a bad key says so', bk.events.at(-1)?.t === 'error' && /ANTHROPIC_API_KEY/.test(bk.events.at(-1).v), bk.events);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
