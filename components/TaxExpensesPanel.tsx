import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import {
  TaxExpense, TaxOrder, ExpenseCategory, EXPENSE_CATEGORIES, MONEY_CHANNELS, MoneyChannel,
  expenseVerified, isOverhead,
} from '../utils/taxEngine';
import type { TaxDocument } from '../utils/taxHealth';
import TaxDocumentsBox from './TaxDocumentsBox';
import type { TaxStore, TaxFocus } from './TaxTab';

/**
 * Money out. Only business overheads lower the profit, and only the ones with
 * an eTIMS invoice carrying his PIN (or an import in customs records under his
 * PIN) are counted as provable — the rest are shown as "at risk".
 */

const money = (n: number) => Math.round(n).toLocaleString('en-US');
const CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  goods_import: 'Goods / import', freight_clearance: 'Freight & clearing', agent_fee: 'Agent fee',
  local_delivery: 'Local delivery', packaging: 'Packaging', shop_rent: 'Shop rent', transport: 'Transport',
  internet_airtime: 'Internet & airtime', bank_mpesa_charges: 'Bank / M-Pesa charges', marketing: 'Marketing', other: 'Other',
};
const CHANNEL_LABEL: Record<MoneyChannel, string> = {
  till: 'Till', bank_kes: 'I&M KES', bank_usd: 'I&M USD', card: 'Card', mpesa_personal: 'Personal M-Pesa', cash: 'Cash',
};
const TAG_LABEL = { business: 'Business', personal: 'Personal', owner_pay: "Owner's pay" } as const;

const blank = (): Partial<TaxExpense> => ({
  date: new Date().toISOString().slice(0, 10), amountKsh: undefined, channel: 'bank_kes', category: 'other',
  description: '', orderKey: null, hasEtimsWithMyPin: false, isImportWithCustomsRecord: false, tag: 'business',
});

const TaxExpensesPanel: React.FC<{
  expenses: TaxExpense[];
  orders: TaxOrder[];
  year: number;
  canSave: boolean;
  store: TaxStore;
  onSaved: (e: TaxExpense) => void;
  onDeleted: (id: string) => void;
  docs: TaxDocument[];
  docsReady: boolean;
  onDocAdded: (d: TaxDocument) => void;
  onDocDeleted: (id: string) => void;
  focus: TaxFocus;
  /** His KRA PIN, when set — shown next to the "with my PIN" checks. */
  ownerPin?: string | null;
}> = ({ expenses, orders, year, canSave, store, onSaved, onDeleted, docs, docsReady, onDocAdded, onDocDeleted, focus, ownerPin }) => {
  const [draft, setDraft] = useState<Partial<TaxExpense> | null>(null);
  const [amount, setAmount] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const list = useMemo(() => expenses.filter(e => e.date.startsWith(`${year}-`)), [expenses, year]);
  const yearOrders = useMemo(() => orders.filter(o => o.date.startsWith(`${year}-`)), [orders, year]);
  const orderName = (key?: string | null) => {
    const o = key ? orders.find(x => x.key === key) : null;
    return o ? `${o.invoiceNumber || o.date} · ${o.clientName}` : '';
  };

  const open = (e?: TaxExpense) => { setErr(''); setDraft(e ? { ...e } : blank()); setAmount(e ? String(e.amountKsh) : ''); };

  useEffect(() => {
    if (!focus || focus.ref.kind !== 'expense') return;
    const id = focus.ref.id;
    const e = expenses.find(x => x.id === id);
    if (!e) return;
    open(e);
    requestAnimationFrame(() => boxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);
  const save = async () => {
    const n = Number(amount.replace(/[, ]/g, ''));
    if (!draft?.date) return setErr('Give it a date.');
    if (!Number.isFinite(n) || n <= 0) return setErr('Type the amount in shillings.');
    setBusy(true); setErr('');
    try { onSaved(await store.saveExpense({ ...draft, amountKsh: n })); setDraft(null); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const verified = list.filter(e => isOverhead(e) && expenseVerified(e)).reduce((t, e) => t + e.amountKsh, 0);
  const atRisk = list.filter(e => isOverhead(e) && !expenseVerified(e)).reduce((t, e) => t + e.amountKsh, 0);
  const ownerPay = list.filter(e => e.tag === 'owner_pay').reduce((t, e) => t + e.amountKsh, 0);

  const field = 'mt-1 w-full px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[12px] font-bold text-gray-800';
  const lab = 'text-[10px] font-black uppercase tracking-wider text-gray-400';

  return (
    <div ref={boxRef} className="bg-white rounded-2xl border border-neutral-100 p-5 scroll-mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Expenses {year}</p>
          <p className="text-[11px] text-gray-500 mt-1">
            Provable <strong className="text-emerald-600">KES {money(verified)}</strong>
            {' · '}at risk <strong className="text-[#c77700]">KES {money(atRisk)}</strong>
            {ownerPay > 0 && <> · owner's pay KES {money(ownerPay)} <span className="text-gray-400">(not deductible)</span></>}
          </p>
        </div>
        {!draft && (
          <button onClick={() => open()}
            className="px-3 py-2 rounded-xl bg-[#0f1a1c] text-white text-[10px] font-black uppercase tracking-wider hover:bg-[#3D8593] flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5" /> Expense
          </button>
        )}
      </div>

      {draft && (
        <div className="mt-4 rounded-2xl border-2 border-[#3D8593]/30 bg-teal-50/20 p-4">
          <div className="flex justify-between">
            <p className="text-[13px] font-black text-gray-900">{draft.id ? 'Edit expense' : 'New expense'}</p>
            <button onClick={() => setDraft(null)} className="p-1.5 rounded-lg hover:bg-white"><X className="w-4 h-4 text-gray-400" /></button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3">
            <label><span className={lab}>Date</span>
              <input type="date" className={field} value={draft.date || ''} onChange={e => setDraft({ ...draft, date: e.target.value })} /></label>
            <label><span className={lab}>Amount (KES)</span>
              <input inputMode="decimal" className={field} value={amount} onChange={e => setAmount(e.target.value)} /></label>
            <label><span className={lab}>What for</span>
              <select className={field} value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value as ExpenseCategory })}>
                {EXPENSE_CATEGORIES.map(c => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
              </select></label>
            <label><span className={lab}>Paid from</span>
              <select className={field} value={draft.channel} onChange={e => setDraft({ ...draft, channel: e.target.value as MoneyChannel })}>
                {MONEY_CHANNELS.map(c => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
              </select></label>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-3">
            <label className="md:col-span-1"><span className={lab}>Description</span>
              <input className={field} value={draft.description || ''} onChange={e => setDraft({ ...draft, description: e.target.value })} /></label>
            <label><span className={lab}>Whose money</span>
              <select className={field} value={draft.tag} onChange={e => setDraft({ ...draft, tag: e.target.value as any })}>
                {Object.entries(TAG_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label>
            <label><span className={lab}>For one order? (optional)</span>
              <select className={field} value={draft.orderKey || ''} onChange={e => setDraft({ ...draft, orderKey: e.target.value || null })}>
                <option value="">No — a general business cost</option>
                {yearOrders.map(o => <option key={o.key} value={o.key}>{orderName(o.key)}</option>)}
              </select></label>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2 mt-3 text-[12px] font-bold text-gray-700">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={!!draft.hasEtimsWithMyPin} onChange={e => setDraft({ ...draft, hasEtimsWithMyPin: e.target.checked })} />
              Has an eTIMS invoice with my KRA PIN{ownerPin ? <span className="font-mono text-gray-400">({ownerPin})</span> : null}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={!!draft.isImportWithCustomsRecord} onChange={e => setDraft({ ...draft, isImportWithCustomsRecord: e.target.checked })} />
              Import in customs records under my PIN{ownerPin ? <span className="font-mono text-gray-400">({ownerPin})</span> : null}
            </label>
          </div>
          <p className="text-[11px] text-gray-500 mt-2 leading-snug">
            {draft.tag === 'owner_pay' ? "Money you pay yourself is drawings — never a business expense."
              : draft.orderKey ? "Tied to one order, so it's already counted there (stock cost, or the client's own money) — it won't be deducted twice."
              : 'Without an eTIMS invoice carrying your PIN, KRA may refuse this cost. It still shows, marked at risk.'}
          </p>
          {draft.id ? (
            <TaxDocumentsBox
              owner={{ expenseId: draft.id }}
              docs={docs.filter(d => d.expenseId === draft.id)}
              defaultKind="etims_invoice"
              canSave={docsReady}
              store={store}
              onAdded={onDocAdded}
              onDeleted={onDocDeleted}
            />
          ) : (
            <p className="text-[11px] text-gray-400 mt-3">Save the expense first, then attach its receipt or eTIMS invoice.</p>
          )}
          {err && <p className="text-[12px] font-bold text-red-600 mt-3">{err}</p>}
          {!canSave && <p className="text-[12px] font-bold text-[#c77700] mt-3">Saving switches on once add_tax_tracker.sql has been run.</p>}
          <div className="flex gap-2 mt-4">
            <button disabled={!canSave || busy} onClick={save}
              className="px-5 py-2.5 rounded-xl bg-[#3D8593] text-white text-[11px] font-black uppercase tracking-wider disabled:opacity-40">
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button onClick={() => setDraft(null)} className="px-5 py-2.5 rounded-xl bg-white border border-neutral-200 text-[11px] font-black uppercase tracking-wider text-gray-500">Cancel</button>
          </div>
        </div>
      )}

      {list.length === 0 ? (
        <p className="text-[12px] text-gray-400 text-center py-6">No expenses recorded for {year} yet.</p>
      ) : (
        <div className="overflow-x-auto mt-3">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="text-left text-[9px] font-black uppercase tracking-widest text-gray-400 border-b border-neutral-100">
                <th className="py-2 pr-3">Date</th><th className="py-2 pr-3">What</th><th className="py-2 pr-3">From</th>
                <th className="py-2 pr-3 text-right">KES</th><th className="py-2 pr-3">Counts as</th><th />
              </tr>
            </thead>
            <tbody>
              {list.map(e => {
                const status = e.tag !== 'business' ? { t: e.tag === 'owner_pay' ? "Owner's pay — not deductible" : 'Personal', c: 'text-gray-400' }
                  : e.orderKey ? { t: 'Part of an order', c: 'text-gray-400' }
                  : expenseVerified(e) ? { t: 'Provable', c: 'text-emerald-600 font-bold' }
                  : { t: 'At risk — no eTIMS', c: 'text-[#c77700] font-bold' };
                return (
                  <tr key={e.id} onClick={() => open(e)} className="border-b border-neutral-50 hover:bg-neutral-50 cursor-pointer">
                    <td className="py-2.5 pr-3 text-gray-500 whitespace-nowrap">{e.date.slice(5).split('-').reverse().join('/')}</td>
                    <td className="py-2.5 pr-3">
                      <p className="font-bold text-gray-800">{CATEGORY_LABEL[e.category]}</p>
                      <p className="text-[10px] text-gray-400 truncate max-w-[260px]">{e.description}{e.orderKey ? ` · ${orderName(e.orderKey)}` : ''}</p>
                    </td>
                    <td className="py-2.5 pr-3 text-gray-500 whitespace-nowrap">{CHANNEL_LABEL[e.channel]}</td>
                    <td className="py-2.5 pr-3 text-right font-bold text-gray-800">{money(e.amountKsh)}</td>
                    <td className={`py-2.5 pr-3 text-[11px] ${status.c}`}>{status.t}</td>
                    <td className="py-2.5 text-right">
                      <button disabled={!canSave}
                        onClick={ev => { ev.stopPropagation(); if (!window.confirm('Delete this expense and any documents attached to it?')) return;
                          (async () => {
                            for (const d of docs.filter(x => x.expenseId === e.id)) { await store.deleteDoc(d); onDocDeleted(d.id); }
                            await store.deleteExpense(e.id); onDeleted(e.id);
                          })().catch(er => setErr(er.message || String(er))); }}
                        className="p-1.5 rounded-lg hover:bg-red-50 disabled:opacity-30"><Trash2 className="w-3.5 h-3.5 text-red-400" /></button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default TaxExpensesPanel;
