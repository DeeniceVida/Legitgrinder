import React, { useMemo, useState } from 'react';
import { HelpCircle, Link2, RotateCcw, Undo2, UserX, PenLine } from 'lucide-react';
import { TaxOrder, TaxOrderRow, TaxSettings, orderFigures, statusCounts } from '../utils/taxEngine';
import { fmtDay } from '../utils/taxHealth';
import type { TaxTransaction } from '../utils/taxImport';
import { IDENTIFY_LABEL, IdentifyStatus, identifyReasons, isWebsiteOrder, needsIdentifying, paymentChannel } from '../utils/taxIdentify';
import type { TaxStore } from './TaxTab';

/**
 * Admin → Tax → To identify.
 *
 * Sales that don't say who bought or what was bought — a guest website
 * checkout, a "Walk-in customer" with no phone, an order with no item written
 * on it. They count in income (money received is income) but are kept out of
 * the paperwork count until he says what each one is.
 */

const money = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;
const moneyIn = (o: TaxOrder, s: TaxSettings) => Number(o.amountPaidKsh) || orderFigures(o, s).grossTurnover;

type Mode = 'describe' | 'link' | null;

const TaxIdentifyPanel: React.FC<{
  orders: TaxOrder[];
  txns: TaxTransaction[];
  settings: TaxSettings;
  year: number;
  ready: boolean;
  store: TaxStore;
  onRowSaved: (row: TaxOrderRow) => void;
}> = ({ orders, txns, settings, year, ready, store, onRowSaved }) => {
  const [open, setOpen] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(null);
  const [desc, setDesc] = useState('');
  const [name, setName] = useState('');
  const [linkTo, setLinkTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [showSorted, setShowSorted] = useState(false);

  const todo = useMemo(() => orders.filter(o => needsIdentifying(o, year)).sort((a, b) => b.date.localeCompare(a.date)), [orders, year]);
  const sorted = useMemo(() => orders.filter(o => o.identifyStatus && o.date.startsWith(`${year}-`)).sort((a, b) => b.date.localeCompare(a.date)), [orders, year]);
  const byKey = useMemo(() => new Map(orders.map(o => [o.key, o])), [orders]);
  const total = todo.reduce((t, o) => t + moneyIn(o, settings), 0);
  // An invoice number where there is one, else what it was, else who.
  const ref = (o: TaxOrder) => o.invoiceNumber || (o.description || '').trim().slice(0, 40) || o.clientName || 'order';

  const start = (o: TaxOrder, m: Mode) => {
    setErr(''); setOpen(o.key); setMode(m);
    setDesc(o.description || ''); setName(identifyReasons(o).includes('who') ? '' : o.clientName || ''); setLinkTo('');
  };

  /** Orders it could be the same sale as: same amount within a fortnight first, then the rest by date. */
  const linkChoices = (o: TaxOrder) => {
    const amt = moneyIn(o, settings), t = Date.parse(o.date);
    const others = orders.filter(x => x.key !== o.key && !x.excluded && statusCounts(x.status) && !needsIdentifying(x) && Math.abs(Date.parse(x.date) - t) < 120 * 864e5);
    const near = (x: TaxOrder) => Math.abs(moneyIn(x, settings) - amt) <= 1 && Math.abs(Date.parse(x.date) - t) <= 14 * 864e5;
    return [...others.filter(near).sort((a, b) => Math.abs(Date.parse(a.date) - t) - Math.abs(Date.parse(b.date) - t)),
            ...others.filter(x => !near(x)).sort((a, b) => b.date.localeCompare(a.date))].map(x => ({ o: x, near: near(x) }));
  };

  const save = async (o: TaxOrder, patch: Partial<TaxOrderRow>) => {
    setErr(''); setBusy(true);
    try {
      const row = await store.saveRow({ ...(o.rowId ? { id: o.rowId } : {}), ...(o.source === 'invoice' ? { invoiceId: o.invoiceId } : {}), ...patch });
      onRowSaved(row);
      setOpen(null); setMode(null);
    } catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };
  const answer = (o: TaxOrder, status: IdentifyStatus) => {
    if (status === 'described') {
      if (!desc.trim()) return setErr('Write what was bought.');
      return save(o, { identifyStatus: 'described', description: desc.trim(), ...(name.trim() ? { clientName: name.trim() } : {}) });
    }
    if (status === 'linked') {
      if (!linkTo) return setErr('Pick the order it is the same sale as.');
      return save(o, { identifyStatus: 'linked', linkedOrderKey: linkTo });
    }
    const what = status === 'personal' ? 'personal money, not business' : 'refunded — the money went back';
    if (!window.confirm(`Mark ${ref(o)} (${money(moneyIn(o, settings))}) as ${what}? It comes out of your income for ${year}. You can undo this.`)) return;
    return save(o, { identifyStatus: status, linkedOrderKey: null });
  };

  const btn = 'px-3 py-1.5 rounded-lg border border-neutral-200 bg-white text-[11px] font-black text-gray-600 hover:border-[#3D8593] hover:text-[#3D8593] flex items-center gap-1.5 disabled:opacity-40';
  const field = 'mt-1 w-full px-3 py-2 rounded-xl bg-white border border-neutral-200 text-[12px] font-bold text-gray-800';

  if (!todo.length && !sorted.length) return null;

  return (
    <div className="bg-white rounded-2xl border border-neutral-100 p-5">
      <div className="flex items-center gap-2">
        <HelpCircle className="w-4 h-4 text-[#3D8593]" />
        <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">To identify {year}</p>
      </div>
      <p className="text-[15px] font-black text-gray-900 mt-1">
        {todo.length ? <>{todo.length === 1 ? "1 sale that doesn't" : `${todo.length} sales that don't`} say who or what <span className="text-gray-400 font-bold text-[12px]">· {money(total)}</span></> : 'All identified'}
      </p>
      <p className="text-[11px] text-gray-500 mt-1 max-w-2xl">
        These count in your income — money received is income — but aren't in the paperwork count above.
        Say what each one was, or mark it as the same sale as another order, personal money, or a refund.
      </p>
      {!ready && <p className="text-[12px] font-bold text-[#c77700] mt-3">Saving answers switches on once add_tax_identify.sql has been run in Supabase.</p>}

      {todo.length > 0 && (
        <div className="mt-4 divide-y divide-neutral-100 border-y border-neutral-100">
          {todo.map(o => {
            const reasons = identifyReasons(o);
            const isOpen = open === o.key;
            return (
              <div key={o.key} className="py-3">
                <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
                  <div className="w-20 text-[12px] text-gray-500 whitespace-nowrap">{fmtDay(o.date)}</div>
                  <div className="flex-1 min-w-[220px]">
                    <p className="text-[12px] font-bold text-gray-800">
                      {o.invoiceNumber && <span className="text-gray-400 mr-1.5">{o.invoiceNumber}</span>}
                      {reasons.includes('who') ? <span className="text-[#c77700]">{o.clientName?.trim() || 'No name'}</span> : o.clientName}
                      {isWebsiteOrder(o) && <span className="ml-2 px-1.5 py-0.5 rounded bg-neutral-100 text-[9px] font-black uppercase tracking-wider text-gray-500">website</span>}
                    </p>
                    <p className="text-[11px] text-gray-500">
                      {reasons.includes('what') ? <span className="text-[#c77700] font-bold">nothing written on what was bought</span> : o.description}
                    </p>
                    <p className="text-[11px] text-gray-400">
                      {paymentChannel(o, txns)}
                      {o.clientPhone && <> · {o.clientPhone}</>}
                      {o.clientEmail && <> · {o.clientEmail}</>}
                    </p>
                  </div>
                  <div className="text-right text-[13px] font-black text-gray-900 whitespace-nowrap">{money(moneyIn(o, settings))}</div>
                </div>
                <div className="flex flex-wrap gap-2 mt-2 sm:pl-24">
                  <button disabled={!ready || busy} className={btn} onClick={() => start(o, 'describe')}><PenLine className="w-3.5 h-3.5" /> Say what it was</button>
                  <button disabled={!ready || busy} className={btn} onClick={() => start(o, 'link')}><Link2 className="w-3.5 h-3.5" /> Same sale as…</button>
                  <button disabled={!ready || busy} className={btn} onClick={() => answer(o, 'personal')}><UserX className="w-3.5 h-3.5" /> Personal</button>
                  <button disabled={!ready || busy} className={btn} onClick={() => answer(o, 'refund')}><RotateCcw className="w-3.5 h-3.5" /> Refunded</button>
                </div>

                {isOpen && mode === 'describe' && (
                  <div className="mt-3 sm:ml-24 rounded-xl bg-neutral-50 border border-neutral-200 p-3 grid sm:grid-cols-2 gap-3">
                    <label className="block"><span className="text-[10px] font-black uppercase tracking-wider text-gray-400">What was bought</span>
                      <input autoFocus className={field} value={desc} onChange={e => setDesc(e.target.value)} placeholder="e.g. Pegboard 60×30 white" /></label>
                    <label className="block"><span className="text-[10px] font-black uppercase tracking-wider text-gray-400">Who bought it (if you know)</span>
                      <input className={field} value={name} onChange={e => setName(e.target.value)} placeholder="Leave blank for a walk-in" /></label>
                    <div className="sm:col-span-2 flex gap-2">
                      <button disabled={busy} onClick={() => answer(o, 'described')} className="px-4 py-2 rounded-xl bg-[#3D8593] text-white text-[11px] font-black uppercase tracking-wider disabled:opacity-40">{busy ? 'Saving…' : 'Save'}</button>
                      <button onClick={() => { setOpen(null); setMode(null); }} className="px-4 py-2 rounded-xl bg-white border border-neutral-200 text-[11px] font-black uppercase tracking-wider text-gray-500">Cancel</button>
                    </div>
                  </div>
                )}
                {isOpen && mode === 'link' && (() => {
                  const choices = linkChoices(o);
                  return (
                    <div className="mt-3 sm:ml-24 rounded-xl bg-neutral-50 border border-neutral-200 p-3">
                      <p className="text-[11px] text-gray-500">Pick the order this money belongs to. This one then comes out of your income, so the sale counts once.</p>
                      <select className={field} value={linkTo} onChange={e => setLinkTo(e.target.value)}>
                        <option value="">Choose an order…</option>
                        {choices.map(({ o: x, near }) => (
                          <option key={x.key} value={x.key}>{near ? '★ ' : ''}{ref(x)} · {x.clientName || 'no name'} · {money(moneyIn(x, settings))} · {fmtDay(x.date)}</option>
                        ))}
                      </select>
                      {choices.some(c => c.near) && <p className="text-[10px] text-gray-400 mt-1">★ same amount, within two weeks</p>}
                      <div className="flex gap-2 mt-3">
                        <button disabled={busy} onClick={() => answer(o, 'linked')} className="px-4 py-2 rounded-xl bg-[#3D8593] text-white text-[11px] font-black uppercase tracking-wider disabled:opacity-40">{busy ? 'Saving…' : 'Link'}</button>
                        <button onClick={() => { setOpen(null); setMode(null); }} className="px-4 py-2 rounded-xl bg-white border border-neutral-200 text-[11px] font-black uppercase tracking-wider text-gray-500">Cancel</button>
                      </div>
                    </div>
                  );
                })()}
                {isOpen && err && <p className="text-[12px] font-bold text-red-600 mt-2 sm:ml-24">{err}</p>}
              </div>
            );
          })}
        </div>
      )}

      {sorted.length > 0 && (
        <div className="mt-4">
          <button onClick={() => setShowSorted(v => !v)} className="text-[11px] font-black text-[#3D8593] hover:underline">
            {showSorted ? 'Hide' : 'Show'} the ones you've sorted ({sorted.length})
          </button>
          {showSorted && (
            <div className="mt-2 space-y-1.5">
              {sorted.map(o => (
                <div key={o.key} className="flex flex-wrap items-center gap-3 text-[12px]">
                  <span className="text-gray-400 w-20">{fmtDay(o.date)}</span>
                  <span className="font-bold text-gray-700">{ref(o)}</span>
                  <span className="text-gray-500">{money(moneyIn(o, settings))}</span>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${o.identifyStatus === 'described' ? 'bg-emerald-50 text-emerald-600' : 'bg-neutral-100 text-gray-500'}`}>
                    {IDENTIFY_LABEL[o.identifyStatus!]}{o.identifyStatus === 'linked' && o.linkedOrderKey ? ` — ${byKey.get(o.linkedOrderKey) ? ref(byKey.get(o.linkedOrderKey)!) : 'order removed'}` : ''}
                    {o.identifyStatus !== 'described' ? ' · not in income' : ''}
                  </span>
                  <button disabled={!ready || busy} onClick={() => save(o, { identifyStatus: null, linkedOrderKey: null })}
                    className="text-[11px] font-bold text-gray-400 hover:text-[#3D8593] flex items-center gap-1 disabled:opacity-40"><Undo2 className="w-3 h-3" /> Undo</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default TaxIdentifyPanel;
