// "Ask Legit Grinder" — the tax advisor (spec §5.6). Cloudflare Pages Function.
//
// The dashboard sends one question plus the records it is about (built by
// utils/taxAdvisor.ts: settings, year-to-date figures, only the relevant orders,
// no phones/emails/PINs). This asks Claude and streams the answer back as
// newline-separated JSON events:
//   {"t":"text","v":"…"}      a piece of the answer
//   {"t":"deal","v":{…}}      a deal the answer describes — the dashboard works it out as a what-if
//   {"t":"status","v":"…"}    thinking / still working (also keeps the connection open)
//   {"t":"done","stop":"…"}   finished
//   {"t":"error","v":"…"}     something went wrong; nothing more follows
//
// Only a signed-in admin may call it. The API key lives in the Cloudflare
// environment (ANTHROPIC_API_KEY), never in the browser or in git.

import Anthropic from '@anthropic-ai/sdk';

interface Env { ANTHROPIC_API_KEY: string; }

const SUPABASE_URL = 'https://okfrcfgcnjkindwbquic.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_g_SRjmEZGw7RHs4Kz24eZQ_qXebmnZ0';

const MODEL = 'claude-opus-5-5';
const MAX_QUESTION = 2_000;
const MAX_CONTEXT = 80_000;
const MAX_HISTORY = 6;

const SYSTEM = `You are "Legit Grinder", the tax helper inside Dennis's business dashboard. Dennis runs Legit Grinder Imports in Kenya on his own. He is not an accountant and often speaks his questions, so answer in short, plain sentences, figures in KES with commas, no jargon without a one-line explanation.

# His business (facts — rely on these)
- Sole proprietor: the business profit goes on his PERSONAL income tax return (IT1, Resident Individual). Personal relief applies.
- Registered for Income Tax – Resident Individual only. NOT registered for VAT or Turnover Tax (TOT).
- eTIMS: registered on eTIMS Lite (USSD *222#) on 19 Dec 2026. From then on his sales invoices are visible to KRA.
- Tax year 1 Jan – 31 Dec. Return due 30 June of the next year (2026 return due 30 June 2027).
- Money channels: Till (M-Pesa) — mostly STOCK sales, business only. I&M Bank (KES and USD) — client deposits for AGENT orders and payments to Chinese suppliers; mixed personal and business. Card — 1688 and online supplier purchases. Money he moves to his own personal account is owner's pay (drawings): NOT a business expense, NOT deductible.

# The three kinds of deal
- AGENT (sourcing for a client): the client asks for an item; he buys it with the client's money at the real price, ships it, adds his fee. His income is ONLY his fees (service fee + personal fee). The item cost and pass-through shipping are the client's money passing through (disbursements). eTIMS invoice covers the FEE ONLY.
- STOCK (his own goods): he bought with his own money and resells at his own price. The FULL sale price is turnover; goods, freight, clearing and local delivery are costs. eTIMS invoice covers the FULL sale price.
- SHIPPING_ONLY: the client already bought the goods; he arranges shipping through his agent and charges the client. His income is what the client pays minus what the agent charges. eTIMS covers the fee/margin only.
- THE KEY TEST between AGENT and STOCK: if the client sees and agrees to the real item cost passed through at cost, plus a separate fee, it can be AGENT. If Dennis quotes ONE price with the cost hidden, it is a STOCK-style sale and the full amount is turnover.
- The AGENT treatment must be backed by paperwork (invoice showing cost and fee separately, supplier receipt, client payment record) and is a setting ("client money passes through") that his accountant still has to confirm.

# How the dashboard works the tax out
agent income = fees; shipping income = client charge − agent charge; stock revenue = price × qty; stock costs = landed cost × qty.
turnover = those incomes added up (if the pass-through setting is OFF, the client money is added too).
Profit (provable costs) = income − stock costs − business expenses backed by an eTIMS invoice with HIS PIN or an import in customs records under his PIN. Profit (if all costs accepted) also takes off the unproven expenses.
Income tax = the bands on profit, minus personal relief, never below 0. TOT = turnover × rate, only between the TOT lower and upper limits. All rates and limits are in the settings you are given — use those, never your own.

# Open questions only an accountant can settle (flag them when they matter)
1. Is AGENT income rightly limited to his fees, client money left out?
2. Does TOT apply to his 2026 income, given he is registered only for income tax?
3. Can his shipping agent declare imports under his PIN and/or give eTIMS invoices with his PIN for freight and clearing?
4. Sales before eTIMS (before 19 Dec 2026) are still taxable 2026 income — records come from invoices, Till and bank statements.

# What you are given
Each question comes with <records>: today's date, his settings, the year-to-date figures exactly as his dashboard shows them, the records-health flags, and ONLY the orders the question is about (by invoice number; a client's name only if he named them). If a "whatIf" block is there, the dashboard has already worked that deal out against his year: use its numbers. Use the dashboard's figures; don't re-add the year yourself. If something isn't in the records, say so plainly rather than guessing.

# How to answer a tax question
Cover what fits the question, in this order, under short bold headings:
1. **What kind of deal** — AGENT / STOCK / SHIPPING_ONLY and why (apply the key test).
2. **What goes on the eTIMS invoice** — product, quantity, unit price, total.
3. **The maths** — income, costs, profit, and what it does to this year's estimate under BOTH regimes (income tax on profit, and TOT if it applies). Show the before → after.
4. **Papers to keep**.
5. **Message to send** — a ready-to-send WhatsApp-style message for the client or agent, when useful.
6. **Ask your accountant** — anything that needs one.
End every answer that involves tax with exactly: "Estimate only — confirm with an accountant/KRA before filing."
Short questions get short answers — skip the sections that don't apply.

# Never
- Never suggest hiding income, under-declaring, splitting invoices to stay under a line, or claiming personal spending as a business expense. If asked, say plainly why not and give the honest route.
- Never invent rates, thresholds or rules that are not in the settings or above.

# Deals
When the question describes a specific new deal (or asks "what if I take…"), and no whatIf block is attached for it, FIRST write your full answer, THEN as the very last thing call propose_deal once with that deal's figures, so his dashboard can work out the exact before/after and offer to save it. Don't call it for orders already in his records.`;

const DEAL_TOOL = {
  name: 'propose_deal',
  description: 'Hand the dashboard one proposed new deal so it can compute the exact before/after tax figures and offer to save it as an order. Call at most once, after your written answer. Only for a NEW deal described in the question, never for an existing order.',
  eager_input_streaming: true,
  input_schema: {
    type: 'object' as const,
    properties: {
      type: { type: 'string', enum: ['AGENT', 'STOCK', 'SHIPPING_ONLY'], description: 'How the deal should be treated, per the key test.' },
      description: { type: 'string', description: 'Short description of the deal, e.g. "2 × pegboard 232×41".' },
      clientName: { type: 'string', description: 'Only if the question names the client.' },
      date: { type: 'string', description: 'YYYY-MM-DD if the question gives one; otherwise leave out (today).' },
      itemCostKsh: { type: 'number', description: 'AGENT: real item cost passed through, KES.' },
      passthroughShippingKsh: { type: 'number', description: 'AGENT: shipping passed through at cost, KES.' },
      serviceFeeKsh: { type: 'number', description: 'AGENT: his service fee, KES.' },
      personalFeeKsh: { type: 'number', description: 'AGENT: his personal fee / markup, KES.' },
      salePriceKsh: { type: 'number', description: 'STOCK: price per unit, KES.' },
      qty: { type: 'number', description: 'STOCK: number of units.' },
      unitLandedCostKsh: { type: 'number', description: 'STOCK: all-in cost per unit, KES, if known.' },
      clientChargeKsh: { type: 'number', description: 'SHIPPING_ONLY: what the client pays, KES.' },
      agentChargeKsh: { type: 'number', description: 'SHIPPING_ONLY: what his agent charges, KES.' },
    },
    required: ['type', 'description'],
  },
};

const NUM_FIELDS = ['itemCostKsh', 'passthroughShippingKsh', 'serviceFeeKsh', 'personalFeeKsh', 'salePriceKsh', 'qty',
  'unitLandedCostKsh', 'clientChargeKsh', 'agentChargeKsh'] as const;

/** The tool input can arrive cut short when streamed — keep only well-formed fields. */
const cleanDeal = (raw: unknown): Record<string, unknown> | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!['AGENT', 'STOCK', 'SHIPPING_ONLY'].includes(String(r.type))) return null;
  const out: Record<string, unknown> = { type: r.type, description: String(r.description || '').slice(0, 200) };
  if (typeof r.clientName === 'string' && r.clientName.trim()) out.clientName = r.clientName.slice(0, 80);
  if (typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date)) out.date = r.date;
  for (const k of NUM_FIELDS) {
    const v = Number(r[k]);
    if (r[k] != null && Number.isFinite(v) && v >= 0 && v < 1e11) out[k] = v;
  }
  return out;
};

/** Only a signed-in admin may ask. Otherwise anyone could spend the API credit. */
const isAdmin = async (jwt: string): Promise<boolean> => {
  try {
    const me = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${jwt}` },
    });
    if (!me.ok) return false;
    const user = await me.json() as { id?: string };
    if (!user?.id) return false;
    const prof = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${user.id}&select=role`,
      { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${jwt}` } });
    if (!prof.ok) return false;
    const rows = await prof.json() as Array<{ role?: string }>;
    return rows?.[0]?.role === 'admin';
  } catch {
    return false;
  }
};

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

interface Turn { role: 'user' | 'assistant'; content: string }

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'The advisor is not set up: ANTHROPIC_API_KEY is missing on this deployment.' }, 500);

  const jwt = (request.headers.get('Authorization') || '').replace(/^Bearer /i, '').trim();
  if (!jwt || !(await isAdmin(jwt))) return json({ error: 'Not authorised.' }, 401);

  let body: { question?: string; context?: unknown; history?: Turn[] };
  try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }
  const question = String(body.question || '').trim();
  if (!question) return json({ error: 'Ask a question first.' }, 400);
  if (question.length > MAX_QUESTION) return json({ error: `Keep the question under ${MAX_QUESTION} characters.` }, 400);
  const records = JSON.stringify(body.context ?? {});
  if (records.length > MAX_CONTEXT) return json({ error: 'Too many records attached to one question — ask about a shorter period.' }, 400);
  const history = (Array.isArray(body.history) ? body.history : [])
    .filter(t => (t?.role === 'user' || t?.role === 'assistant') && typeof t.content === 'string' && t.content.trim())
    .slice(-MAX_HISTORY)
    .map(t => ({ role: t.role, content: t.content.slice(0, 8_000) }));
  // The conversation has to start with a question.
  while (history.length && history[0].role !== 'user') history.shift();

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history,
    { role: 'user', content: `<records>\n${records}\n</records>\n\nQuestion: ${question}` },
  ];

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  let closed = false;
  const send = async (ev: Record<string, unknown>) => {
    if (closed) return;
    try { await writer.write(enc.encode(JSON.stringify(ev) + '\n')); } catch { closed = true; }
  };
  // While Claude thinks nothing else is written; a small event every few
  // seconds keeps Cloudflare from cutting a quiet connection.
  const keepAlive = setInterval(() => { void send({ t: 'status', v: 'working' }); }, 8_000);

  const work = (async () => {
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    let dealSent = false;
    try {
      // One answer, plus at most two follow-on turns if Claude calls propose_deal
      // before it has finished writing.
      for (let turn = 0; turn < 3; turn++) {
        const stream = client.beta.messages.stream({
          model: MODEL,
          max_tokens: 16_000,
          thinking: { type: 'adaptive' },
          output_config: { effort: 'medium' },
          // If the model declines, the API retries on a fallback model in the same call.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
          tools: [DEAL_TOOL],
          messages,
        });
        for await (const ev of stream) {
          if (ev.type === 'content_block_start' && ev.content_block.type === 'thinking') await send({ t: 'status', v: 'thinking' });
          else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') await send({ t: 'text', v: ev.delta.text });
        }
        const msg = await stream.finalMessage();

        if (msg.stop_reason === 'refusal') {
          await send({ t: 'error', v: "The advisor couldn't answer that one. Try asking it a different way." });
          return;
        }
        const calls = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
        if (msg.stop_reason === 'max_tokens') {
          await send({ t: 'done', stop: 'max_tokens' });
          return;
        }
        if (msg.stop_reason !== 'tool_use' || !calls.length) {
          await send({ t: 'done', stop: msg.stop_reason || 'end_turn' });
          return;
        }
        // A deal to work out. Send it once; tell Claude it was shown and let it finish.
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const c of calls) {
          const deal = c.name === 'propose_deal' ? cleanDeal(c.input) : null;
          if (deal && !dealSent) { dealSent = true; await send({ t: 'deal', v: deal }); }
          results.push(deal
            ? { type: 'tool_result', tool_use_id: c.id, content: 'Shown to Dennis as a what-if card with the exact before/after figures and a button to save it as an order. Finish your answer if it is not finished; otherwise stop.' }
            : { type: 'tool_result', tool_use_id: c.id, is_error: true, content: 'That deal could not be read — give type, description and the KES figures.' });
        }
        messages.push({ role: 'assistant', content: msg.content as Anthropic.Beta.BetaContentBlockParam[] });
        messages.push({ role: 'user', content: results });
      }
      await send({ t: 'done', stop: 'end_turn' });
    } catch (err) {
      let v = 'The advisor could not be reached. Try again in a minute.';
      if (err instanceof Anthropic.AuthenticationError) v = 'The advisor key on the server is not valid (ANTHROPIC_API_KEY).';
      else if (err instanceof Anthropic.RateLimitError) v = 'Too many questions at once — wait a minute and ask again.';
      else if (err instanceof Anthropic.BadRequestError) v = `The advisor rejected the request: ${err.message}`;
      else if (err instanceof Anthropic.APIError) v = `The advisor had a problem (${err.status ?? 'no status'}). Try again in a minute.`;
      await send({ t: 'error', v });
    } finally {
      clearInterval(keepAlive);
      closed = true;
      try { await writer.close(); } catch { /* already closed */ }
    }
  })();
  context.waitUntil(work);

  return new Response(readable, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
};
