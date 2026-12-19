import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Link2, Wallet } from 'lucide-react';
import { MoneyChannel, TaxOrder, TaxSettings } from '../utils/taxEngine';
import { TaxTransaction, TxnTag, TXN_TAGS, matchPayment, similarUntagged, channelMonths, counterparty } from '../utils/taxImport';
import type { TaxStore, TaxFocus } from './TaxTab';

/**
 * Every imported M-Pesa / Till / bank line, and a fast way to say what each
 * one was. Untagged lines show first. One click tags a line; lines to the
 * same payee can then be tagged in one go. Money in can be linked to the
 * order it paid for — a suggestion appears when the amount fits one order.
 *
 * Below: the money-channels view (spec §5.4) — each channel, month by month,
 * split business / client money / personal / owner's pay.
 */

const money = (n: number) => Math.round(n).toLocaleString('en-US');
const CHANNEL_LABEL: Record<MoneyChannel, string> = {
  till: 'Till', bank_kes: 'I&M KES', bank_usd: 'I&M USD', card: 'Card', mpesa_personal: 'Personal M-Pesa', cash: 'Cash',
};
const TAG_LABEL: Record<TxnTag, string> = {
  business_income: 'Business', business_expense: 'Business cost', client_disbursement: 'Client money',
  personal: 'Personal', owner_pay: "Owner's money", refund: 'Refund',
};
const TAG_CHIP: Record<TxnTag, string> = {
  business_income: 'bg-teal-50 text-[#3D8593]', business_expense: 'bg-teal-50 text-[#3D8593]',
  client_disbursement: 'bg-indigo-50 text-indigo-600', personal: 'bg-neutral-100 text-gray-500',
  owner_pay: 'bg-amber-50 text-[#c77700]', refund: 'bg-neutral-100 text-gray-500',
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PAGE = 50;

const TaxTransactionsPanel: React.FC<{
  txns: TaxTransaction[];
  orders: TaxOrder[];
  settings: TaxSettings;
  year: number;
  ready: boolean;
  store: TaxStore;
  onTagged: (r: { txn: TaxTransaction; expense?: any; removedExpense?: boolean }) => void;
  focus: TaxFocus;
}> = ({ txns, orders, settings, year, ready, store, onTagged, focus }) => {
  const [show, setShow] = useState<'untagged' | 'all' | TxnTag>('untagged');
  const [channel, setChannel] = useState<'' | MoneyChannel>('');
  const [month, setMonth] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [offer, setOffer] = useState<{ tag: TxnTag; payee: string; ids: string[] } | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [chanTab, setChanTab] = useState<MoneyChannel | ''>('');
  const boxRef = useRef<HTMLDivElement>(null);

  const yearTxns = useMemo(() => txns.filter(t => t.date.startsWith(`${year}-`)), [txns, year]);
  const yearOrders = useMemo(() => orders.filter(o => o.date.startsWith(`${year}-`) || o.date.startsWith(`${year - 1}-`)), [orders, year]);
  const orderLabel = (key?: string | null) => {
    const o = key ? orders.find(x => x.key === key) : null;
    return o ? `${o.invoiceNumber || o.date} · ${o.clientName}` : key || '';
  };

  useEffect(() => {
    if (!focus || focus.ref.kind !== 'transaction') return;
    const t = txns.find(x => x.id === (focus.ref as any).id);
    if (!t) return;
    setShow(t.tag ? 'all' : 'untagged'); setChannel(''); setMonth(t.date.slice(5, 7)); setLimit(1000);
    setHighlight(t.id);
    requestAnimationFrame(() => setTimeout(() =>
      document.getElementById(`txn-${t.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const list = useMemo(() => yearTxns
    .filter(t => show === 'all' ? true : show === 'untagged' ? !t.tag : t.tag === show)
    .filter(t => !channel || t.channel === channel)
    .filter(t => !month || t.date.slice(5, 7) === month)
    .sort((a, b) => b.date.localeCompare(a.date)), [yearTxns, show, channel, month]);

  const untaggedCount = yearTxns.filter(t => !t.tag).length;

  const tag = async (t: TaxTransaction, newTag: TxnTag | null, orderKey?: string | null, method?: TaxTransaction['matchMethod']) => {
    setErr(''); setBusyId(t.id);
    try {
      const keepOrder = newTag === 'business_income' || newTag === 'client_disbursement';
      const linkTo = keepOrder ? (orderKey !== undefined ? orderKey : t.orderKey) : null;
      // Keeping the same link keeps how it was made ("matched by M-Pesa code").
      const how = method ?? (orderKey === undefined ? t.matchMethod : undefined);
      const r = await store.tagTxn(t, { tag: newTag, orderKey: linkTo, matchMethod: how });
      onTagged(r);
      const same = newTag ? similarUntagged(t, txns) : [];
      setOffer(same.length ? { tag: newTag!, payee: counterparty(t.description), ids: same.map(x => x.id) } : null);
    } catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusyId(null); }
  };

  const tagAll = async () => {
    if (!offer) return;
    const todo = txns.filter(t => offer.ids.includes(t.id));
    setOffer(null); setErr('');
    for (const t of todo) {
      setBusyId(t.id);
      try { onTagged(await store.tagTxn(t, { tag: offer.tag, orderKey: null })); }
      catch (e: any) { setErr(e.message || String(e)); break; }
    }
    setBusyId(null);
  };

  const sel = 'px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[11px] font-bold text-gray-700';
  const channels = useMemo(() => channelMonths(txns, year), [txns, year]);
  const chanKeys = [...channels.keys()];
  const activeChan = chanTab && channels.has(chanTab) ? chanTab : chanKeys[0];

  if (!txns.length) {
    return (
      <div className="bg-white rounded-2xl border border-neutral-100 p-5">
        <div className="flex items-center gap-2">
          <Wallet className="w-4 h-4 text-[#3D8593]" />
          <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Money in and out</p>
        </div>
        <p className="text-[12px] text-gray-500 mt-2">
          {ready ? 'No statements imported yet. Use Import above with an M-Pesa, Till or I&M statement, and every line shows here to tag.'
            : 'Statement lines show here once add_tax_imports.sql has been run and a statement imported.'}
        </p>
      </div>
    );
  }

  return (
    <div ref={boxRef} className="bg-white rounded-2xl border border-neutral-100 p-5 scroll-mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4 text-[#3D8593]" />
            <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Money in and out {year}</p>
          </div>
          <p className="text-[11px] text-gray-500 mt-1">
            {untaggedCount ? <><strong className="text-[#c77700]">{untaggedCount} line{untaggedCount === 1 ? '' : 's'} to tag.</strong> One click each — you'll be offered the rest from the same payee.</>
              : 'Every line is tagged.'}
            {' '}"Owner's money" is your own: salary you pay yourself, or money you put in. It is never a business cost.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 mt-4">
        <select className={sel} value={show} onChange={e => { setShow(e.target.value as any); setLimit(PAGE); }}>
          <option value="untagged">Not tagged yet</option>
          <option value="all">Everything</option>
          {(Object.keys(TAG_LABEL) as TxnTag[]).map(t => <option key={t} value={t}>{TAG_LABEL[t]}</option>)}
        </select>
        <select className={sel} value={channel} onChange={e => setChannel(e.target.value as any)}>
          <option value="">All channels</option>
          {chanKeys.map(c => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
        </select>
        <select className={sel} value={month} onChange={e => setMonth(e.target.value)}>
          <option value="">All months</option>
          {MONTHS.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}
        </select>
        <span className="text-[11px] font-bold text-gray-400 self-center ml-1">{list.length} line{list.length === 1 ? '' : 's'}</span>
      </div>

      {offer && (
        <div className="mt-3 flex flex-wrap items-center gap-3 bg-teal-50/60 border border-teal-100 rounded-2xl p-3">
          <p className="text-[12px] font-bold text-gray-700 flex-1">
            {offer.ids.length} more line{offer.ids.length === 1 ? '' : 's'} to "<span className="uppercase">{offer.payee}</span>" — tag {offer.ids.length === 1 ? 'it' : 'them all'} {TAG_LABEL[offer.tag]} too?
          </p>
          <button onClick={tagAll} className="px-4 py-2 rounded-xl bg-[#3D8593] text-white text-[10px] font-black uppercase tracking-wider">Yes, tag {offer.ids.length}</button>
          <button onClick={() => setOffer(null)} className="px-3 py-2 rounded-xl text-[10px] font-black uppercase tracking-wider text-gray-500">No</button>
        </div>
      )}
      {err && <p className="text-[12px] font-bold text-red-600 mt-3">{err}</p>}

      <ul className="mt-3 divide-y divide-neutral-100">
        {list.slice(0, limit).map(t => {
          const suggestion = t.direction === 'in' && !t.orderKey ? matchPayment(t, orders, settings) : null;
          return (
            <li id={`txn-${t.id}`} key={t.id} className={`py-3 ${highlight === t.id ? 'bg-amber-50/60 -mx-2 px-2 rounded-xl' : ''} ${busyId === t.id ? 'opacity-50' : ''}`}>
              <div className="flex flex-wrap items-start gap-3">
                <span className={`mt-0.5 w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${t.direction === 'in' ? 'bg-emerald-50 text-emerald-600' : 'bg-neutral-100 text-gray-500'}`}>
                  {t.direction === 'in' ? <ArrowDownLeft className="w-4 h-4" /> : <ArrowUpRight className="w-4 h-4" />}
                </span>
                <div className="flex-1 min-w-[200px]">
                  <p className="text-[12px] font-bold text-gray-800">{t.description || '—'}</p>
                  <p className="text-[10px] text-gray-400">
                    {t.date} · {CHANNEL_LABEL[t.channel]}{t.reference ? ` · ${t.reference}` : ''}
                    {t.originalAmount ? ` · ${t.currency} ${money(t.originalAmount)}` : ''}
                  </p>
                  {t.orderKey && (
                    <p className="text-[11px] font-bold text-[#3D8593] mt-1 flex items-center gap-1">
                      <Link2 className="w-3.5 h-3.5" /> {orderLabel(t.orderKey)}
                      {t.matchMethod === 'reference' && <span className="text-gray-400 font-medium">(matched by M-Pesa code)</span>}
                      <button className="ml-1 text-gray-400 underline font-medium" onClick={() => tag(t, t.tag, null)}>unlink</button>
                    </p>
                  )}
                  {suggestion && (
                    <button onClick={() => tag(t, 'business_income', suggestion.orderKey, 'amount')}
                      className="mt-1 text-[11px] font-bold text-indigo-600 hover:underline">
                      Looks like {suggestion.label} — link it
                    </button>
                  )}
                </div>
                <p className={`text-[13px] font-black whitespace-nowrap ${t.direction === 'in' ? 'text-emerald-600' : 'text-gray-800'}`}>
                  {t.direction === 'in' ? '+' : '−'}{money(t.amountKsh)}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 mt-2 ml-10">
                {TXN_TAGS[t.direction].map(o => (
                  <button key={o.tag} disabled={!ready || busyId === t.id}
                    onClick={() => tag(t, t.tag === o.tag ? null : o.tag)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-black transition-colors disabled:opacity-40 ${t.tag === o.tag ? TAG_CHIP[o.tag] + ' ring-1 ring-current' : 'bg-neutral-50 text-gray-500 hover:bg-neutral-100'}`}>
                    {o.label}
                  </button>
                ))}
                {t.direction === 'in' && (t.tag === 'business_income' || t.tag === 'client_disbursement') && (
                  linking === t.id ? (
                    <select autoFocus className={sel} value={t.orderKey || ''}
                      onChange={e => { setLinking(null); tag(t, t.tag, e.target.value || null, 'manual'); }}
                      onBlur={() => setLinking(null)}>
                      <option value="">— no order —</option>
                      {yearOrders.map(o => <option key={o.key} value={o.key}>{orderLabel(o.key)}</option>)}
                    </select>
                  ) : (
                    <button onClick={() => setLinking(t.id)} className="px-2.5 py-1 rounded-lg text-[10px] font-black text-[#3D8593] hover:bg-teal-50">
                      {t.orderKey ? 'Change order' : 'Link to order'}
                    </button>
                  )
                )}
                {t.tag === 'business_expense' && <span className="text-[10px] text-gray-400 ml-1">added to Expenses — add its eTIMS there</span>}
              </div>
            </li>
          );
        })}
      </ul>
      {list.length === 0 && <p className="text-[12px] text-gray-400 text-center py-6">{show === 'untagged' ? 'Nothing left to tag here.' : 'No lines match.'}</p>}
      {list.length > limit && (
        <button onClick={() => setLimit(l => l + PAGE)} className="w-full mt-3 py-2.5 rounded-xl bg-neutral-50 text-[11px] font-black text-gray-500">
          Show more ({list.length - limit} left)
        </button>
      )}

      {/* Money channels */}
      {chanKeys.length > 0 && activeChan && (
        <div className="mt-8 border-t border-neutral-100 pt-5">
          <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Money channels {year}</p>
          <div className="flex flex-wrap gap-2 mt-3">
            {chanKeys.map(c => (
              <button key={c} onClick={() => setChanTab(c)}
                className={`px-3 py-1.5 rounded-full text-[10px] font-black uppercase tracking-wider ${activeChan === c ? 'bg-[#3D8593] text-white' : 'bg-neutral-50 text-gray-500'}`}>
                {CHANNEL_LABEL[c]}
              </button>
            ))}
          </div>
          <div className="overflow-x-auto mt-3">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-right text-[9px] font-black uppercase tracking-widest text-gray-400 border-b border-neutral-100">
                  <th className="py-2 pr-3 text-left">Month</th>
                  <th className="py-2 pr-3">Business in</th>
                  <th className="py-2 pr-3">Business out</th>
                  <th className="py-2 pr-3">Client money in / out</th>
                  <th className="py-2 pr-3">Personal</th>
                  <th className="py-2 pr-3">Owner's money <span className="normal-case font-bold">(not deductible)</span></th>
                  <th className="py-2">Not tagged</th>
                </tr>
              </thead>
              <tbody>
                {channels.get(activeChan)!.map((m, i) => m.count === 0 ? null : (
                  <tr key={i} className="text-right border-b border-neutral-50">
                    <td className="py-2 pr-3 text-left font-bold text-gray-700">{MONTHS[i]}</td>
                    <td className="py-2 pr-3 font-bold text-emerald-600">{m.businessIn ? money(m.businessIn) : '—'}</td>
                    <td className="py-2 pr-3 text-gray-700">{m.businessOut ? money(m.businessOut) : '—'}</td>
                    <td className="py-2 pr-3 text-indigo-600">{m.clientIn || m.clientOut ? `${money(m.clientIn)} / ${money(m.clientOut)}` : '—'}</td>
                    <td className="py-2 pr-3 text-gray-500">{m.personal ? money(m.personal) : '—'}</td>
                    <td className="py-2 pr-3 text-[#c77700]">{m.ownerPay ? money(m.ownerPay) : '—'}</td>
                    <td className={`py-2 ${m.untagged ? 'text-red-500 font-bold' : 'text-gray-300'}`}>{m.untagged ? money(m.untagged) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default TaxTransactionsPanel;
