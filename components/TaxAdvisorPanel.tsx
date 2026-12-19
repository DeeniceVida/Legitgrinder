import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calculator, ChevronDown, Send, Sparkles, Square, Trash2 } from 'lucide-react';
import {
  TaxExpense, TaxOrder, TaxOrderRow, TaxOrderType, TaxSettings, YearSummary, nairobiDate,
} from '../utils/taxEngine';
import type { HealthFlag } from '../utils/taxHealth';
import { ProposedDeal, WhatIfFigures, WhatIfResult, dealProblems, dealToRow, simulateDeal, whatIfDelta } from '../utils/taxWhatIf';
import { AdvisorContext, buildAdvisorContext, orderRef } from '../utils/taxAdvisor';
import type { AdvisorEvent, TaxAdvice } from '../services/tax';
import type { TaxStore } from './TaxTab';

/**
 * "Ask Legit Grinder" (spec §5.6). Questions go to functions/api/tax-advisor.ts
 * with the year's figures and only the records they're about. A deal can be
 * tried as a what-if first — worked out here with the same engine, nothing
 * saved — and turned into a real order with one button. Every answer is kept
 * (tax_advice_log), with its order when it was about one.
 */

const EXAMPLES = [
  'A client wants 2 pegboards 232×41 at 30,000 each. Is that agent or stock, and what goes on the eTIMS invoice?',
  'How close am I to the 1M TOT line?',
  'What paperwork am I missing for December?',
  'If I take a 1M machine order with a 10,000 fee, how does it change my tax estimate?',
];

const TYPE_LABEL: Record<TaxOrderType, string> = { AGENT: 'Agent', STOCK: 'Stock', SHIPPING_ONLY: 'Shipping only' };
const money = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;
const signed = (n: number) => (n > 0 ? `+${money(n)}` : n < 0 ? `−${money(-n)}` : '—');

interface Turn {
  id: number;
  q: string;
  a: string;
  state: 'asking' | 'thinking' | 'done' | 'error';
  err?: string;
  deal?: ProposedDeal;
  logId?: string;
  focusKey?: string | null;
  cut?: boolean;
}

/** **bold**, "- " bullets and headings — enough for the advisor's plain answers. */
const Rich: React.FC<{ text: string }> = ({ text }) => {
  const inline = (s: string, k: number) => s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    /^\*\*[^*]+\*\*$/.test(part) ? <strong key={`${k}-${i}`}>{part.slice(2, -2)}</strong> : <React.Fragment key={`${k}-${i}`}>{part}</React.Fragment>);
  return (
    <div className="space-y-1.5">
      {text.split('\n').map((raw, k) => {
        const line = raw.replace(/\s+$/, '');
        if (!line.trim()) return <div key={k} className="h-1" />;
        const h = /^#{1,4}\s+(.*)$/.exec(line);
        if (h) return <p key={k} className="font-black text-gray-900 pt-1">{inline(h[1].replace(/\*\*/g, ''), k)}</p>;
        const b = /^\s*[-•*]\s+(.*)$/.exec(line);
        if (b) return <p key={k} className="pl-4 relative"><span className="absolute left-0 text-[#3D8593]">•</span>{inline(b[1], k)}</p>;
        return <p key={k}>{inline(line, k)}</p>;
      })}
    </div>
  );
};

// --- demo: a made-up answer, so the screen can be tried without the server ------------

const DEMO_DEALS: [RegExp, ProposedDeal][] = [
  [/machine/i, { type: 'AGENT', description: '1M machine — client pays the real price + 10,000 fee', itemCostKsh: 1_000_000, serviceFeeKsh: 10_000 }],
  [/pegboard/i, { type: 'STOCK', description: '2 × pegboard 232×41', salePriceKsh: 30_000, qty: 2, unitLandedCostKsh: 11_740 }],
];

const demoAsk = async (q: string, ctx: AdvisorContext, onEvent: (e: AdvisorEvent) => void, signal?: AbortSignal) => {
  const y = ctx.yearToDate;
  const deal = ctx.whatIf ? null : DEMO_DEALS.find(([re]) => re.test(q))?.[1];
  const text = [
    '**Demo answer — made up on this page, no AI was asked.**',
    '',
    `**Where you stand** — turnover so far ${money(y.turnover)}; the TOT line is ${money(y.totLine)}, so ${money(Math.max(0, y.turnoverLeftBeforeTotLine))} to go.`,
    `- Income tax (provable costs): ${money(y.incomeTaxVerified)}`,
    `- Turnover Tax if it applies: ${money(y.totTax)}`,
    ctx.whatIf ? `- With the deal: turnover ${signed(ctx.whatIf.yearToDate.change.turnover)}, profit ${signed(ctx.whatIf.yearToDate.change.profitVerified)}.` : '',
    deal ? '\nThe deal is worked out below — check the figures, then save it if you take it.' : '',
    '',
    'Estimate only — confirm with an accountant/KRA before filing.',
  ].filter(l => l !== '').join('\n');
  onEvent({ t: 'status', v: 'thinking' });
  for (const w of text.split(/(?<= )/)) {
    if (signal?.aborted) return;
    await new Promise(r => setTimeout(r, 12));
    onEvent({ t: 'text', v: w });
  }
  if (deal) onEvent({ t: 'deal', v: deal as unknown as Record<string, unknown> });
  onEvent({ t: 'done', stop: 'end_turn' });
};

// --- the what-if card --------------------------------------------------------------------

const ROWS: [keyof WhatIfFigures, string][] = [
  ['turnover', 'Turnover'],
  ['profitVerified', 'Profit (provable costs)'],
  ['incomeTaxVerified', 'Income tax (provable costs)'],
  ['incomeTaxIfAllAllowed', 'Income tax (if all costs accepted)'],
  ['totTax', 'Turnover Tax (if TOT applies)'],
];

const WhatIfCard: React.FC<{
  w: WhatIfResult;
  canSave: boolean;
  saved: string | null;
  saving: boolean;
  onSave: () => void;
  onAsk: () => void;
  onEdit: () => void;
  asking: boolean;
}> = ({ w, canSave, saved, saving, onSave, onAsk, onEdit, asking }) => {
  const d = whatIfDelta(w.before, w.after);
  const pd = whatIfDelta(w.projectedBefore, w.projectedAfter);
  const f = w.figures;
  return (
    <div className="mt-3 rounded-2xl border border-[#3D8593]/30 bg-[#3D8593]/[0.04] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[9px] font-black uppercase tracking-widest text-[#3D8593]">What if — not saved</p>
          <p className="text-[13px] font-black text-gray-900 mt-1">{w.deal.description || 'Proposed deal'}</p>
          <p className="text-[11px] text-gray-500">{TYPE_LABEL[w.deal.type]} · {w.order.date}{w.deal.clientName ? ` · ${w.deal.clientName}` : ''}</p>
        </div>
        <button onClick={onEdit} className="text-[10px] font-black uppercase tracking-wider text-[#3D8593] hover:underline">Change figures</button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mt-3 text-[11px]">
        <div className="bg-white rounded-xl p-2.5"><p className="text-gray-400 font-bold">Your income</p><p className="font-black text-gray-900">{money(f.income)}</p></div>
        <div className="bg-white rounded-xl p-2.5"><p className="text-gray-400 font-bold">Costs</p><p className="font-black text-gray-900">{money(f.cogs)}</p></div>
        <div className="bg-white rounded-xl p-2.5"><p className="text-gray-400 font-bold">Profit</p><p className="font-black text-gray-900">{money(f.profit)}</p></div>
        <div className="bg-white rounded-xl p-2.5"><p className="text-gray-400 font-bold">eTIMS invoice for</p><p className="font-black text-gray-900">{money(f.etimsShouldCover)}</p></div>
      </div>
      {f.costMissing && w.deal.type === 'STOCK' && (
        <p className="text-[11px] font-bold text-[#c77700] mt-2">No landed cost given — profit counts the whole sale until you add it.</p>
      )}

      <div className="overflow-x-auto mt-3">
        <table className="w-full text-[11px]">
          <thead>
            <tr className="text-[9px] font-black uppercase tracking-widest text-gray-400">
              <th className="text-left py-1.5 pr-2"></th>
              <th className="text-right py-1.5 px-2">{w.year} so far</th>
              <th className="text-right py-1.5 px-2">With the deal</th>
              <th className="text-right py-1.5 px-2">Change</th>
              <th className="text-right py-1.5 pl-2">By 31 Dec</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([k, label]) => (
              <tr key={k} className="border-t border-neutral-100">
                <td className="py-1.5 pr-2 font-bold text-gray-700">{label}</td>
                <td className="py-1.5 px-2 text-right text-gray-500">{money(w.before[k])}</td>
                <td className="py-1.5 px-2 text-right font-black text-gray-900">{money(w.after[k])}</td>
                <td className={`py-1.5 px-2 text-right font-black ${d[k] > 0 ? 'text-[#c77700]' : 'text-gray-400'}`}>{signed(d[k])}</td>
                <td className="py-1.5 pl-2 text-right text-gray-500" title={`On course for ${money(w.projectedBefore[k])} without it`}>
                  {money(w.projectedAfter[k])} <span className="text-gray-400">({signed(pd[k])})</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[10px] text-gray-400 mt-1">"By 31 Dec" adds this deal once to the year's projection — a one-off isn't scaled up.</p>

      {w.crossesTotLine && (
        <p className="text-[11px] font-black text-red-600 mt-2">This deal takes your {w.year} turnover over the {money(w.totLine)} TOT line.</p>
      )}
      {!w.crossesTotLine && w.turnoverGapAfter > 0 && (
        <p className="text-[11px] text-gray-600 mt-2">After it, {money(w.turnoverGapAfter)} of turnover to go before the {money(w.totLine)} TOT line.</p>
      )}

      <div className="flex flex-wrap gap-2 mt-3">
        {saved ? (
          <p className="text-[11px] font-bold text-emerald-700">{saved}</p>
        ) : (
          <button disabled={!canSave || saving} onClick={onSave}
            className="px-4 py-2 rounded-xl bg-[#0f1a1c] text-white text-[10px] font-black uppercase tracking-wider hover:bg-[#3D8593] disabled:opacity-40">
            {saving ? 'Saving…' : 'Save as a real order'}
          </button>
        )}
        <button disabled={asking} onClick={onAsk}
          className="px-4 py-2 rounded-xl bg-white border border-neutral-200 text-[10px] font-black uppercase tracking-wider text-gray-600 disabled:opacity-40">
          Ask the advisor about it
        </button>
      </div>
      <p className="text-[10px] text-gray-400 mt-2">Estimates only — not tax advice. Confirm with an accountant/KRA before filing.</p>
    </div>
  );
};

// --- the deal form -----------------------------------------------------------------------

type DealDraft = Record<string, string>;
const FIELDS: Record<TaxOrderType, [keyof ProposedDeal, string][]> = {
  AGENT: [['itemCostKsh', "Item's real cost (client's money)"], ['passthroughShippingKsh', 'Shipping passed through'], ['serviceFeeKsh', 'Your service fee'], ['personalFeeKsh', 'Your personal fee']],
  STOCK: [['salePriceKsh', 'Price per unit'], ['qty', 'Quantity'], ['unitLandedCostKsh', 'Landed cost per unit (if known)']],
  SHIPPING_ONLY: [['clientChargeKsh', 'Client pays'], ['agentChargeKsh', 'Your agent charges']],
};
const draftFrom = (d: ProposedDeal): DealDraft => {
  const out: DealDraft = { type: d.type, description: d.description || '', clientName: d.clientName || '', date: d.date || '' };
  for (const list of Object.values(FIELDS)) for (const [k] of list) { const v = d[k]; if (v != null && v !== '') out[k] = String(v); }
  return out;
};
const dealFrom = (x: DealDraft): ProposedDeal => {
  const type = (x.type || 'AGENT') as TaxOrderType;
  const d: any = { type, description: x.description?.trim() || '' };
  if (x.clientName?.trim()) d.clientName = x.clientName.trim();
  if (x.date?.trim()) d.date = x.date.trim();
  for (const [k] of FIELDS[type]) {
    const v = Number(String(x[k] ?? '').replace(/[,\s]/g, ''));
    if (String(x[k] ?? '').trim() && Number.isFinite(v)) d[k] = v;
  }
  return d as ProposedDeal;
};

const DealForm: React.FC<{ draft: DealDraft; onChange: (d: DealDraft) => void; onRun: () => void; onCancel: () => void; problems: string[] }> =
  ({ draft, onChange, onRun, onCancel, problems }) => {
    const type = (draft.type || 'AGENT') as TaxOrderType;
    const inp = 'w-full px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[12px] font-bold text-gray-800';
    const set = (k: string, v: string) => onChange({ ...draft, [k]: v });
    return (
      <div className="mt-3 rounded-2xl border border-neutral-200 p-4">
        <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Try a deal — nothing is saved</p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-3">
          <label className="text-[10px] font-bold text-gray-500">Kind of deal
            <select className={inp} value={type} onChange={e => set('type', e.target.value)}>
              {(Object.keys(TYPE_LABEL) as TaxOrderType[]).map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
          </label>
          <label className="text-[10px] font-bold text-gray-500 md:col-span-2">What is it
            <input className={inp} value={draft.description || ''} onChange={e => set('description', e.target.value)} placeholder="e.g. 2 × pegboard 232×41" />
          </label>
          {FIELDS[type].map(([k, label]) => (
            <label key={k} className="text-[10px] font-bold text-gray-500">{label}
              <input className={inp} inputMode="numeric" value={draft[k] || ''} onChange={e => set(k, e.target.value)} placeholder={k === 'qty' ? '1' : 'KES'} />
            </label>
          ))}
          <label className="text-[10px] font-bold text-gray-500">Client (optional)
            <input className={inp} value={draft.clientName || ''} onChange={e => set('clientName', e.target.value)} />
          </label>
          <label className="text-[10px] font-bold text-gray-500">Date (optional)
            <input className={inp} type="date" value={draft.date || ''} onChange={e => set('date', e.target.value)} />
          </label>
        </div>
        {problems.length > 0 && <ul className="mt-2 text-[11px] font-bold text-[#c77700] list-disc pl-5">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        <div className="flex gap-2 mt-3">
          <button onClick={onRun} className="px-4 py-2 rounded-xl bg-[#3D8593] text-white text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5">
            <Calculator className="w-3.5 h-3.5" /> Work it out
          </button>
          <button onClick={onCancel} className="px-4 py-2 rounded-xl bg-white border border-neutral-200 text-[10px] font-black uppercase tracking-wider text-gray-500">Close</button>
        </div>
      </div>
    );
  };

// --- saved answers -----------------------------------------------------------------------

export const AdviceList: React.FC<{
  items: TaxAdvice[];
  orders: TaxOrder[];
  onDelete?: (a: TaxAdvice) => void;
  compact?: boolean;
}> = ({ items, orders, onDelete, compact }) => {
  const [open, setOpen] = useState<string | null>(null);
  const byKey = useMemo(() => new Map(orders.map(o => [o.key, o])), [orders]);
  return (
    <ul className="space-y-2">
      {items.map(a => {
        const o = a.orderKey ? byKey.get(a.orderKey) : undefined;
        return (
          <li key={a.id} className="rounded-xl border border-neutral-100 bg-white">
            <button onClick={() => setOpen(open === a.id ? null : a.id)} className="w-full text-left px-3 py-2 flex items-start gap-2">
              <ChevronDown className={`w-3.5 h-3.5 mt-0.5 shrink-0 text-gray-400 transition-transform ${open === a.id ? 'rotate-180' : ''}`} />
              <span className="flex-1 min-w-0">
                <span className="block text-[12px] font-bold text-gray-800 truncate">{a.question}</span>
                <span className="block text-[10px] text-gray-400">
                  {nairobiDate(a.createdAt)}{!compact && o ? ` · about ${orderRef(o)}` : ''}{a.deal ? ' · what-if' : ''}
                </span>
              </span>
            </button>
            {open === a.id && (
              <div className="px-3 pb-3 text-[12px] text-gray-700 leading-relaxed">
                <Rich text={a.answer} />
                {onDelete && (
                  <button onClick={() => { if (window.confirm('Delete this answer?')) onDelete(a); }}
                    className="mt-2 text-[10px] font-black uppercase tracking-wider text-red-500 flex items-center gap-1">
                    <Trash2 className="w-3 h-3" /> Delete
                  </button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
};

// --- the panel ---------------------------------------------------------------------------

const TaxAdvisorPanel: React.FC<{
  orders: TaxOrder[];
  expenses: TaxExpense[];
  settings: TaxSettings;
  summary: YearSummary;
  health: HealthFlag[];
  year: number;
  store: TaxStore;
  demo?: boolean;
  /** Orders can be saved (add_tax_tracker.sql has run). */
  canSave: boolean;
  /** Answers can be kept (add_tax_advice.sql has run). */
  logReady: boolean;
  advice: TaxAdvice[];
  onAdviceAdded: (a: TaxAdvice) => void;
  onAdviceLinked: (id: string, orderKey: string) => void;
  onAdviceDeleted: (id: string) => void;
  onRowSaved: (row: TaxOrderRow) => void;
  /** "Ask about this order" from the orders list; n changes on every click. */
  askAbout: { key: string; n: number } | null;
}> = (p) => {
  const { orders, expenses, settings, summary, health, year, store, demo, canSave, logReady, advice } = p;
  const [q, setQ] = useState('');
  const [aboutKey, setAboutKey] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<DealDraft | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [deal, setDeal] = useState<ProposedDeal | null>(null);
  // The questions asked about the deal on screen — their answers move to its order when it is saved.
  const [dealTurns, setDealTurns] = useState<number[]>([]);
  const savedKeyRef = useRef<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nextId = useRef(1);
  const today = nairobiDate(new Date().toISOString());

  const choices = useMemo(() => orders.filter(o => o.date.startsWith(`${year}-`)), [orders, year]);

  useEffect(() => {
    if (!p.askAbout) return;
    setAboutKey(p.askAbout.key);
    requestAnimationFrame(() => {
      boxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      inputRef.current?.focus();
    });
    // Only a new click should move the screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.askAbout]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const dealRef = useRef<ProposedDeal | null>(null);
  dealRef.current = deal;
  const whatIf = useMemo(() => deal ? simulateDeal(orders, expenses, settings, deal, today) : null,
    [deal, orders, expenses, settings, today]);

  const patchTurn = (id: number, f: (t: Turn) => Partial<Turn>) => setTurns(prev => prev.map(t => (t.id === id ? { ...t, ...f(t) } : t)));

  const showDeal = (d: ProposedDeal, fromTurn: number | null) => {
    setDeal(d); setDraft(null); setProblems([]); setSaved(null); setDealTurns(fromTurn == null ? [] : [fromTurn]);
    savedKeyRef.current = null;
  };

  const ask = async (question: string, withWhatIf: WhatIfResult | null = null) => {
    const text = question.trim();
    if (!text || busy) return;
    const id = nextId.current++;
    // A question about a what-if deal isn't about the order picked below — it is
    // filed with the deal, and moves to its order if the deal is saved.
    const focusKey = withWhatIf ? null : aboutKey || null;
    const context = buildAdvisorContext({
      question: text, orders, expenses, settings, summary, health, year, today, focusKey, whatIf: withWhatIf,
    });
    const history = turns.filter(t => t.state === 'done' && t.a).slice(-3)
      .flatMap(t => [{ role: 'user' as const, content: t.q }, { role: 'assistant' as const, content: t.a }]);
    setTurns(prev => [...prev, { id, q: text, a: '', state: 'asking', focusKey }]);
    if (withWhatIf) setDealTurns(prev => [...prev, id]);
    setQ('');
    setBusy(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    let answer = '';
    let got: ProposedDeal | null = null;
    let ok = false;
    let cut = false;
    const onEvent = (ev: AdvisorEvent) => {
      if (ev.t === 'text') { answer += ev.v; patchTurn(id, () => ({ a: answer, state: 'asking' })); }
      else if (ev.t === 'status' && ev.v === 'thinking') patchTurn(id, t => (t.a ? {} : { state: 'thinking' }));
      else if (ev.t === 'deal') {
        got = ev.v as unknown as ProposedDeal;
        patchTurn(id, () => ({ deal: got! }));
        showDeal(got, id);
      } else if (ev.t === 'done') { ok = true; cut = ev.stop === 'max_tokens'; patchTurn(id, () => ({ state: 'done', cut })); }
      else if (ev.t === 'error') patchTurn(id, () => ({ state: 'error', err: ev.v }));
    };
    try {
      if (demo) await demoAsk(text, context, onEvent, ctrl.signal);
      else await store.askAdvisor(text, context, history, onEvent, ctrl.signal);
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
    if (ctrl.signal.aborted) {
      patchTurn(id, t => ({ state: t.a ? 'done' : 'error', err: t.a ? undefined : 'Stopped.', cut: !!t.a }));
      return;
    }
    // Keep the answer with its order (spec: "log questions and answers per order").
    if (ok && answer.trim() && logReady) {
      try {
        const dealKept = (got || withWhatIf?.deal || null) as unknown as Record<string, unknown> | null;
        // Asked about a deal that has been saved meanwhile: file it with that order.
        const orderKey = focusKey ?? (withWhatIf && withWhatIf.deal === dealRef.current ? savedKeyRef.current : null);
        const saved = await store.addAdvice({ orderKey, question: text, answer, deal: dealKept, year });
        p.onAdviceAdded(saved);
        patchTurn(id, () => ({ logId: saved.id }));
      } catch { /* the answer is still on screen; only keeping it failed */ }
    }
  };

  const stop = () => abortRef.current?.abort();

  const saveDeal = async () => {
    if (!deal) return;
    setSaving(true);
    try {
      const row = await store.saveRow(dealToRow(deal, today));
      p.onRowSaved(row);
      const key = `man:${row.id}`;
      savedKeyRef.current = key;
      // The answers about the deal now belong to the new order.
      for (const turn of turns.filter(t => dealTurns.includes(t.id) && t.logId && !t.focusKey)) {
        try { await store.linkAdvice(turn.logId!, key); p.onAdviceLinked(turn.logId!, key); } catch { /* the order is saved either way */ }
      }
      setSaved('Saved as an order with status "Quoted" — it counts once you change the status (e.g. to deposit paid). Find it under Orders → "Every status".');
    } catch (e: any) {
      setSaved(null);
      window.alert(`Couldn't save it: ${e?.message || e}`);
    } finally {
      setSaving(false);
    }
  };

  const runDraft = () => {
    if (!draft) return;
    const d = dealFrom(draft);
    const probs = dealProblems(d);
    setProblems(probs);
    if (!probs.length) showDeal(d, null);
  };

  const logged = advice.slice(0, showLog ? 200 : 0);

  return (
    <div ref={boxRef} className="bg-white rounded-2xl border border-neutral-100 p-5 scroll-mt-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[9px] font-black uppercase tracking-widest text-gray-400 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-[#3D8593]" /> Ask Legit Grinder
          </p>
          <p className="text-[11px] text-gray-500 mt-1">
            Ask about a deal, your tax estimate or your paperwork. It sees this year's figures and only the orders your question is about — never phone numbers, emails or your PIN.
          </p>
        </div>
        <button onClick={() => { setDraft({ type: 'AGENT' }); setProblems([]); }}
          className="px-3 py-2 rounded-xl bg-white border border-neutral-200 text-[10px] font-black uppercase tracking-wider text-gray-600 flex items-center gap-1.5">
          <Calculator className="w-3.5 h-3.5" /> Try a deal
        </button>
      </div>

      {turns.length === 0 && (
        <div className="flex flex-wrap gap-2 mt-3">
          {EXAMPLES.map(x => (
            <button key={x} onClick={() => { setQ(x); inputRef.current?.focus(); }}
              className="text-left px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-100 text-[11px] font-bold text-gray-600 hover:border-[#3D8593]/40 max-w-full">
              {x}
            </button>
          ))}
        </div>
      )}

      {turns.length > 0 && (
        <div className="mt-3 space-y-3">
          {turns.map(t => (
            <div key={t.id}>
              <p className="text-[12px] font-black text-gray-900">{t.q}</p>
              {t.focusKey && (() => {
                const o = orders.find(x => x.key === t.focusKey);
                return <p className="text-[10px] text-gray-400">About {o ? `${orderRef(o)} · ${(o.description || o.clientName || '').slice(0, 50)}` : 'an order'}</p>;
              })()}
              <div className="mt-1.5 rounded-xl bg-neutral-50 px-3 py-2.5 text-[12px] text-gray-700 leading-relaxed">
                {t.a ? <Rich text={t.a} /> : t.state === 'error' ? null : (
                  <p className="text-gray-400 font-bold animate-pulse">{t.state === 'thinking' ? 'Thinking it through…' : 'Asking…'}</p>
                )}
                {t.state === 'error' && <p className="text-red-600 font-bold">{t.err}</p>}
                {t.cut && <p className="text-[#c77700] font-bold mt-1">The answer stopped early — ask again for the rest.</p>}
                {t.state === 'done' && t.logId && <p className="text-[10px] text-gray-400 mt-2">Kept with your records.</p>}
              </div>
            </div>
          ))}
        </div>
      )}

      {draft && (
        <DealForm draft={draft} onChange={setDraft} onRun={runDraft} onCancel={() => setDraft(null)} problems={problems} />
      )}
      {whatIf && !draft && (
        <WhatIfCard w={whatIf} canSave={canSave} saved={saved} saving={saving} asking={busy}
          onSave={saveDeal}
          onEdit={() => { setDraft(draftFrom(whatIf.deal)); setProblems([]); }}
          onAsk={() => ask(`If I take this deal (${whatIf.deal.description || TYPE_LABEL[whatIf.deal.type]}), how does it change my tax estimate, and what should I do?`, whatIf)} />
      )}

      <div className="mt-3 flex flex-col md:flex-row gap-2">
        <select value={aboutKey} onChange={e => setAboutKey(e.target.value)}
          className="px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[11px] font-bold text-gray-700 md:w-64">
          <option value="">Not about one order</option>
          {choices.map(o => (
            <option key={o.key} value={o.key}>About {orderRef(o)} · {(o.description || o.clientName || '').slice(0, 34)}</option>
          ))}
        </select>
        <textarea ref={inputRef} value={q} onChange={e => setQ(e.target.value)} rows={2}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(q); } }}
          placeholder="Ask a question…"
          className="flex-1 px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[12px] font-bold text-gray-800 resize-y" />
        {busy ? (
          <button onClick={stop} className="px-4 py-2 rounded-xl bg-white border border-neutral-200 text-[10px] font-black uppercase tracking-wider text-gray-600 flex items-center justify-center gap-1.5">
            <Square className="w-3.5 h-3.5" /> Stop
          </button>
        ) : (
          <button onClick={() => void ask(q)} disabled={!q.trim()}
            className="px-4 py-2 rounded-xl bg-[#3D8593] text-white text-[10px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 disabled:opacity-40">
            <Send className="w-3.5 h-3.5" /> Ask
          </button>
        )}
      </div>

      <p className="text-[10px] text-gray-400 mt-2">
        Estimates only — not tax advice. Confirm with an accountant/KRA before filing.
        {demo ? ' Demo: answers here are made up on this page; no AI is asked.' : ''}
        {!logReady && !demo ? ' Answers aren\'t being kept yet — run add_tax_advice.sql in Supabase to keep them with your orders.' : ''}
      </p>

      {advice.length > 0 && (
        <div className="mt-4 border-t border-neutral-100 pt-3">
          <button onClick={() => setShowLog(s => !s)} className="text-[10px] font-black uppercase tracking-wider text-gray-500 flex items-center gap-1">
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showLog ? 'rotate-180' : ''}`} />
            Earlier answers ({advice.length})
          </button>
          {showLog && (
            <div className="mt-2">
              <AdviceList items={logged} orders={orders} onDelete={async a => {
                try { await store.deleteAdvice(a.id); p.onAdviceDeleted(a.id); } catch (e: any) { window.alert(`Couldn't delete it: ${e?.message || e}`); }
              }} />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default TaxAdvisorPanel;
