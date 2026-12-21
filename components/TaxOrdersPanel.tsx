import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import {
  TaxOrder, TaxOrderRow, TaxOrderType, TaxOrderStatus, TaxSettings, ORDER_STATUSES,
  orderFigures, statusCounts, applyRow, ownerPin,
} from '../utils/taxEngine';
import { docHealth, TaxDocument } from '../utils/taxHealth';
import TaxDocumentsBox from './TaxDocumentsBox';
import type { TaxStore, TaxFocus } from './TaxTab';

/**
 * The orders behind the tax figures: every invoice, plus anything typed in
 * here by hand. Clicking an invoice opens its tax details — what the invoice
 * can't say (eTIMS number, the real type, cancelled, personal). A blank box
 * keeps the invoice's own figure; the invoice itself is never changed.
 */

const money = (n: number) => Math.round(n).toLocaleString('en-US');
const n0 = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const TYPE_LABEL: Record<TaxOrderType, string> = { AGENT: 'Agent', STOCK: 'Stock', SHIPPING_ONLY: 'Shipping only' };
const TYPE_CHIP: Record<TaxOrderType, string> = {
  AGENT: 'bg-teal-50 text-[#3D8593]', STOCK: 'bg-indigo-50 text-indigo-600', SHIPPING_ONLY: 'bg-amber-50 text-[#c77700]',
};
const STATUS_LABEL: Record<TaxOrderStatus, string> = {
  quoted: 'Quoted (not paid)', deposit_paid: 'Deposit paid', ordered: 'Ordered', in_transit: 'In transit',
  delivered: 'Delivered', paid_in_full: 'Paid in full', cancelled: 'Cancelled',
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type EtimsState = { text: string; tone: 'ok' | 'warn' | 'bad' | 'none' };

export const etimsState = (o: TaxOrder, s: TaxSettings): EtimsState => {
  const f = orderFigures(o, s);
  if (o.etimsInvoiceNo) {
    if (o.type !== 'STOCK' && s.treatDisbursementsAsPassThrough && (o.etimsAmountKsh || 0) > f.income + 1)
      return { text: 'Covers full amount', tone: 'warn' };
    return { text: o.etimsInvoiceNo, tone: 'ok' };
  }
  if (!statusCounts(o.status) || o.excluded) return { text: '—', tone: 'none' };
  if (o.date >= s.etimsStartDate) return { text: 'Missing', tone: 'bad' };
  return { text: 'Before eTIMS', tone: 'none' };
};
const TONE = { ok: 'text-emerald-600', warn: 'text-[#c77700] font-black', bad: 'text-red-600 font-black', none: 'text-gray-300' };

const TaxOrdersPanel: React.FC<{
  orders: TaxOrder[];
  rows: TaxOrderRow[];
  settings: TaxSettings;
  year: number;
  canSave: boolean;
  store: TaxStore;
  onRowSaved: (row: TaxOrderRow) => void;
  onRowDeleted: (id: string) => void;
  docs: TaxDocument[];
  docsReady: boolean;
  /** Orders a Till / bank line has been linked to — proof the client paid. */
  paidKeys: Set<string>;
  /** The payment-code column exists (add_tax_imports.sql has run). Until then the box is hidden and never sent. */
  refReady: boolean;
  onDocAdded: (d: TaxDocument) => void;
  onDocDeleted: (id: string) => void;
  /** The health panel asked for this order. */
  focus: TaxFocus;
  /** Extra boxes under an open order — the advisor's answers about it. */
  orderExtras?: (order: TaxOrder) => React.ReactNode;
}> = ({ orders, rows, settings, year, canSave, store, onRowSaved, onRowDeleted, docs, docsReady, paidKeys, refReady, onDocAdded, onDocDeleted, focus, orderExtras }) => {
  const [type, setType] = useState<'' | TaxOrderType>('');
  const [status, setStatus] = useState<'' | 'counts' | TaxOrderStatus>('counts');
  const [month, setMonth] = useState('');
  const [limit, setLimit] = useState(40);
  const [editing, setEditing] = useState<{ order?: TaxOrder; newType?: TaxOrderType } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focus || focus.ref.kind !== 'order') return;
    const key = focus.ref.key;
    const o = orders.find(x => x.key === key);
    if (!o) return;
    setEditing({ order: o });
    requestAnimationFrame(() => boxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    // Only a new click should reopen — not every change to the order list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  // Keep an open editor showing the latest version of its order after a save elsewhere.
  const editingOrder = editing?.order ? orders.find(o => o.key === editing.order!.key) || editing.order : undefined;

  const list = useMemo(() => orders.filter(o =>
    o.date.startsWith(`${year}-`)
    && (!type || o.type === type)
    && (!status || (status === 'counts' ? statusCounts(o.status) && !o.excluded : o.status === status))
    && (!month || o.date.slice(5, 7) === month)
  ), [orders, year, type, status, month]);

  const sel = 'px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[11px] font-bold text-gray-700';

  return (
    <div ref={boxRef} className="bg-white rounded-2xl border border-neutral-100 p-5 scroll-mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Orders {year}</p>
          <p className="text-[11px] text-gray-500 mt-1">Click an order to add its eTIMS number, fix its type, or mark it cancelled or personal.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {(['AGENT', 'STOCK', 'SHIPPING_ONLY'] as TaxOrderType[]).map(t => (
            <button key={t} onClick={() => setEditing({ newType: t })}
              className="px-3 py-2 rounded-xl bg-[#0f1a1c] text-white text-[10px] font-black uppercase tracking-wider hover:bg-[#3D8593] flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5" /> {TYPE_LABEL[t]}
            </button>
          ))}
        </div>
      </div>

      {editing && (
        <OrderEditor
          key={editing.order?.key || editing.newType}
          order={editingOrder}
          row={editingOrder?.rowId ? rows.find(r => r.id === editingOrder.rowId) : undefined}
          docs={editingOrder ? docs.filter(d => d.orderKey === editingOrder.key) : []}
          docsReady={docsReady}
          paidKeys={paidKeys}
          refReady={refReady}
          store={store}
          onDocAdded={onDocAdded}
          onDocDeleted={onDocDeleted}
          newType={editing.newType}
          extras={editingOrder && orderExtras ? orderExtras(editingOrder) : null}
          settings={settings}
          canSave={canSave}
          onClose={() => setEditing(null)}
          onSave={async patch => {
            const saved = await store.saveRow(patch);
            onRowSaved(saved);
            setEditing(null);
          }}
          onDelete={async id => {
            // A typed-in order takes its files with it. An invoice's papers stay:
            // the invoice is still there, only its tax details were cleared.
            const o = editingOrder;
            if (o && o.source === 'manual') {
              for (const d of docs.filter(x => x.orderKey === o.key)) { await store.deleteDoc(d); onDocDeleted(d.id); }
            }
            await store.deleteRow(id);
            onRowDeleted(id);
            setEditing(null);
          }}
        />
      )}

      <div className="flex flex-wrap gap-2 mt-4">
        <select className={sel} value={type} onChange={e => setType(e.target.value as any)}>
          <option value="">All types</option>
          {(Object.keys(TYPE_LABEL) as TaxOrderType[]).map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select>
        <select className={sel} value={status} onChange={e => setStatus(e.target.value as any)}>
          <option value="counts">Counted in tax</option>
          <option value="">Every status</option>
          {ORDER_STATUSES.map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
        <select className={sel} value={month} onChange={e => setMonth(e.target.value)}>
          <option value="">All months</option>
          {MONTHS.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}
        </select>
        <span className="text-[11px] font-bold text-gray-400 self-center ml-1">{list.length} order{list.length === 1 ? '' : 's'}</span>
      </div>

      <div className="overflow-x-auto mt-3">
        <table className="w-full text-[12px]">
          <thead>
            <tr className="text-left text-[9px] font-black uppercase tracking-widest text-gray-400 border-b border-neutral-100">
              <th className="py-2 pr-3">Date</th>
              <th className="py-2 pr-3">Client</th>
              <th className="py-2 pr-3">Type</th>
              <th className="py-2 pr-3 text-right">Income</th>
              <th className="py-2 pr-3 text-right">Turnover</th>
              <th className="py-2 pr-3 text-right">Profit</th>
              <th className="py-2 pr-3">eTIMS</th>
              <th className="py-2">Paperwork</th>
            </tr>
          </thead>
          <tbody>
            {list.slice(0, limit).map(o => {
              const f = orderFigures(o, settings);
              const et = etimsState(o, settings);
              const off = o.excluded || !statusCounts(o.status);
              const dh = docHealth(o, docs, paidKeys);
              return (
                <tr key={o.key} onClick={() => setEditing({ order: o })}
                  className={`border-b border-neutral-50 hover:bg-neutral-50 cursor-pointer ${off ? 'opacity-50' : ''}`}>
                  <td className="py-2.5 pr-3 whitespace-nowrap text-gray-500">{o.date.slice(5).split('-').reverse().join('/')}</td>
                  <td className="py-2.5 pr-3">
                    <p className="font-bold text-gray-800 truncate max-w-[220px]">{o.clientName || '—'}</p>
                    <p className="text-[10px] text-gray-400 truncate max-w-[220px]">
                      {o.invoiceNumber ? `${o.invoiceNumber} · ` : 'Typed in · '}{o.description}
                    </p>
                  </td>
                  <td className="py-2.5 pr-3 whitespace-nowrap">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${TYPE_CHIP[o.type]}`}>{TYPE_LABEL[o.type]}</span>
                    {o.excluded && <span className="ml-1 text-[10px] font-bold text-gray-400">personal</span>}
                    {o.status === 'cancelled' && <span className="ml-1 text-[10px] font-bold text-gray-400">cancelled</span>}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-bold text-gray-800">
                    {money(f.income)}
                    {f.feeMissing && <span className="block text-[10px] text-[#c77700]">no fee</span>}
                  </td>
                  <td className="py-2.5 pr-3 text-right text-gray-600">{money(f.turnover)}</td>
                  <td className="py-2.5 pr-3 text-right text-gray-600">
                    {f.costMissing ? <span className="text-[#c77700] font-bold">no cost</span> : money(f.profit)}
                  </td>
                  <td className={`py-2.5 pr-3 text-[11px] whitespace-nowrap ${TONE[et.tone]}`}>{et.text}</td>
                  <td className={`py-2.5 text-[11px] font-bold whitespace-nowrap ${off ? 'text-gray-300' : dh.missing.length ? 'text-[#c77700]' : 'text-emerald-600'}`}
                    title={dh.missing.length ? `Missing: ${dh.missing.join(', ')}` : 'All there'}>
                    {off ? '—' : `${dh.have}/${dh.required}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {list.length === 0 && <p className="text-[12px] text-gray-400 text-center py-8">No orders match.</p>}
        {list.length > limit && (
          <button onClick={() => setLimit(l => l + 40)} className="w-full mt-3 py-2.5 rounded-xl bg-neutral-50 text-[11px] font-black text-gray-500">
            Show more ({list.length - limit} left)
          </button>
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------

type Draft = Record<string, string | boolean>;
const NUM_FIELDS = ['itemCostKsh', 'passthroughShippingKsh', 'serviceFeeKsh', 'personalFeeKsh', 'salePriceKsh', 'qty',
  'unitLandedCostKsh', 'clientChargeKsh', 'agentChargeKsh', 'etimsAmountKsh'];

const OrderEditor: React.FC<{
  order?: TaxOrder;
  /** The saved tax row behind this order, if any. */
  row?: TaxOrderRow;
  newType?: TaxOrderType;
  docs: TaxDocument[];
  docsReady: boolean;
  paidKeys: Set<string>;
  refReady: boolean;
  store: TaxStore;
  onDocAdded: (d: TaxDocument) => void;
  onDocDeleted: (id: string) => void;
  settings: TaxSettings;
  canSave: boolean;
  onClose: () => void;
  onSave: (row: Partial<TaxOrderRow>) => Promise<void>;
  onDelete: (rowId: string) => Promise<void>;
  extras?: React.ReactNode;
}> = ({ order, row, newType, docs, docsReady, paidKeys, refReady, store, onDocAdded, onDocDeleted, settings, canSave, onClose, onSave, onDelete, extras }) => {
  const fromInvoice = order?.source === 'invoice';
  // The boxes hold what is SAVED in the tax row. On an invoice, an empty box
  // means "keep what the invoice says", and shows the invoice's figure greyed.
  const [d, setD] = useState<Draft>(() => {
    const customs = docsReady ? { customsUnderMyPin: false } : {};
    if (!order) return { type: newType || 'AGENT', status: 'paid_in_full', date: new Date().toISOString().slice(0, 10), qty: '1', excluded: false, ...customs };
    const r: any = row || {};
    const out: Draft = { excluded: !!r.excluded, ...(docsReady ? { customsUnderMyPin: !!r.customsUnderMyPin } : {}) };
    for (const k of ['date', 'clientName', 'clientKraPin', 'description', 'etimsInvoiceNo', 'etimsIssuedAt', 'notes', ...(refReady ? ['paymentRef'] : []), ...NUM_FIELDS])
      out[k] = r[k] == null ? '' : String(r[k]);
    out.type = r.type || (fromInvoice ? '' : order.type);
    out.status = r.status || (fromInvoice ? '' : order.status);
    return out;
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Which paper the attach box starts on; the eTIMS button switches it.
  const [docKind, setDocKind] = useState<'etims_invoice' | undefined>(undefined);
  const docsRef = useRef<HTMLDivElement>(null);

  const type = ((d.type as string) || order?.type || 'AGENT') as TaxOrderType;

  // An agent invoice: item cost, shipping, fee and personal fee are SHARES of
  // what the client is charged. Show how the boxes split it as you type.
  const numOrNull = (k: string) => {
    const v = String(d[k] ?? '').replace(/,/g, '').trim();
    return v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
  };
  const split = (fromInvoice && type === 'AGENT' && order?.invoiceSplit && n0(order.invoiceTotalKsh) > 0)
    ? applyRow({ ...order, ...order.invoiceSplit, personalFeeKsh: 0, type: 'AGENT' }, {
        id: 'preview',
        itemCostKsh: numOrNull('itemCostKsh'),
        passthroughShippingKsh: numOrNull('passthroughShippingKsh'),
        serviceFeeKsh: numOrNull('serviceFeeKsh'),
        personalFeeKsh: numOrNull('personalFeeKsh'),
      })
    : null;
  const splitTotal = split ? n0(split.itemCostKsh) + n0(split.passthroughShippingKsh) + n0(split.serviceFeeKsh) + n0(split.personalFeeKsh) : 0;
  const invoiceTotal = n0(order?.invoiceTotalKsh);
  const ph = (k: string) => {
    if (!fromInvoice || !order) return '';
    if (k === 'itemCostKsh' && split && numOrNull('itemCostKsh') == null
        && ['passthroughShippingKsh', 'serviceFeeKsh', 'personalFeeKsh'].some(f => numOrNull(f) != null))
      return `${money(split.itemCostKsh)} (rest of the ${money(invoiceTotal)})`;
    const v: any = (order as any)[k];
    return v == null || v === '' ? '' : NUM_FIELDS.includes(k) ? `${Number(v).toLocaleString('en-US')} (invoice)` : `${v} (invoice)`;
  };
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setD(p => ({ ...p, [k]: e.target.value }));

  const input = (k: string, labelText: string, kind: 'text' | 'num' | 'date' = 'num') => (
    <label className="block">
      <span className="text-[10px] font-black uppercase tracking-wider text-gray-400">{labelText}</span>
      <input
        type={kind === 'date' ? 'date' : 'text'}
        inputMode={kind === 'num' ? 'decimal' : undefined}
        value={(d[k] as string) ?? ''}
        placeholder={ph(k)}
        onChange={set(k)}
        className="mt-1 w-full px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[12px] font-bold text-gray-800"
      />
    </label>
  );

  const save = async () => {
    setErr('');
    const row: any = { id: order?.rowId };
    if (fromInvoice) row.invoiceId = order!.invoiceId;
    for (const [k, v] of Object.entries(d)) {
      if (k === 'excluded' || k === 'customsUnderMyPin') { row[k] = v ? true : null; continue; }
      if (NUM_FIELDS.includes(k)) {
        const s = String(v).replace(/[, ]/g, '');
        if (s === '') { row[k] = null; continue; }
        const n = Number(s);
        if (!Number.isFinite(n) || n < 0) { setErr(`"${v}" isn't a number.`); return; }
        row[k] = n;
      } else row[k] = v === '' ? null : v;
    }
    if (!fromInvoice) {
      if (!row.date) { setErr('Give the order a date.'); return; }
      row.type = type;
    }
    setBusy(true);
    try { await onSave(row); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  };

  return (
    <div className="mt-4 rounded-2xl border-2 border-[#3D8593]/30 bg-teal-50/20 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[13px] font-black text-gray-900">
            {order ? (order.invoiceNumber ? `${order.invoiceNumber} — ${order.clientName}` : order.clientName || 'Order') : `New ${TYPE_LABEL[type].toLowerCase()} order`}
          </p>
          {fromInvoice && (
            <p className="text-[11px] text-gray-500 mt-0.5">
              Read from the invoice{order?.convertedFrom ? ` (${order.convertedFrom}, converted at ${settings.usdKshRate})` : ''}.
              Fill in a box only to change what the tax maths uses — the invoice itself is not touched.
            </p>
          )}
        </div>
        <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-white"><X className="w-4 h-4 text-gray-400" /></button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4">
        <label className="block">
          <span className="text-[10px] font-black uppercase tracking-wider text-gray-400">Type</span>
          <select value={d.type as string} onChange={set('type')}
            className="mt-1 w-full px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[12px] font-bold text-gray-800">
            {fromInvoice && <option value="">As worked out ({TYPE_LABEL[order!.type]})</option>}
            {(Object.keys(TYPE_LABEL) as TaxOrderType[]).map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="text-[10px] font-black uppercase tracking-wider text-gray-400">Status</span>
          <select value={d.status as string} onChange={set('status')}
            className="mt-1 w-full px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[12px] font-bold text-gray-800">
            {fromInvoice && <option value="">As on the invoice ({STATUS_LABEL[order!.status]})</option>}
            {ORDER_STATUSES.map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        {input('date', 'Date', 'date')}
        {input('clientName', 'Client', 'text')}
      </div>

      <p className="text-[10px] text-gray-500 mt-3 leading-snug">
        {type === 'AGENT' && 'Agent: you buy with the client\'s money at the real price and add a fee. Only the fees are your income. Test: does the client see the real item cost plus a separate fee? If you quoted one price, it\'s a Stock sale.'}
        {type === 'STOCK' && 'Stock: your own goods at your own price. The full sale is turnover; the landed cost (goods + freight + clearing + delivery) is the cost.'}
        {type === 'SHIPPING_ONLY' && 'Shipping only: the client already bought the goods. Your income is what they pay you minus what the agent charges.'}
      </p>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3">
        {type === 'AGENT' && <>
          {input('itemCostKsh', 'Item cost (client money)')}
          {input('passthroughShippingKsh', 'Shipping passed through')}
          {input('serviceFeeKsh', 'Service fee')}
          {input('personalFeeKsh', 'Personal fee / markup')}
        </>}
        {type === 'STOCK' && <>
          {input('salePriceKsh', 'Sale price each')}
          {input('qty', 'Quantity')}
          {input('unitLandedCostKsh', 'Landed cost each')}
        </>}
        {type === 'SHIPPING_ONLY' && <>
          {input('clientChargeKsh', 'Client pays you')}
          {input('agentChargeKsh', 'Agent charges you')}
        </>}
      </div>
      {split && (
        <div className={`mt-2 rounded-xl px-3 py-2 text-[11px] leading-snug ${Math.round(splitTotal) === Math.round(invoiceTotal) ? 'bg-teal-50 text-[#2b6570]' : 'bg-amber-50 text-[#a85d00]'}`}>
          Item cost {money(split.itemCostKsh)} + shipping {money(split.passthroughShippingKsh)} + your fee {money(n0(split.serviceFeeKsh) + n0(split.personalFeeKsh))}
          {' '}= <strong>KES {money(splitTotal)}</strong>
          {Math.round(splitTotal) === Math.round(invoiceTotal)
            ? <> — matches the invoice total. Shipping and your fee come <em>out of</em> the {money(invoiceTotal)}; they don't add to it.</>
            : <> — but the client is charged <strong>KES {money(invoiceTotal)}</strong> on the invoice. These should add up to that. Leave item cost empty and it fills itself with whatever is left.</>}
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3">
        {input('etimsInvoiceNo', 'eTIMS invoice no.', 'text')}
        {input('etimsAmountKsh', 'eTIMS amount')}
        {input('etimsIssuedAt', 'eTIMS issued', 'date')}
        {input('clientKraPin', 'Client KRA PIN (optional)', 'text')}
      </div>
      {order && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" disabled={!docsReady}
            onClick={() => { setDocKind('etims_invoice'); setTimeout(() => docsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); }}
            className="px-3 py-1.5 rounded-lg bg-white border border-[#3D8593] text-[#3D8593] text-[10px] font-black uppercase tracking-wider disabled:opacity-40">
            Upload the eTIMS invoice from iTax
          </button>
          <span className="text-[10.5px] text-gray-500 leading-snug">
            {docs.some(x => x.kind === 'etims_invoice')
              ? (String(d.etimsInvoiceNo || '').trim() ? 'eTIMS invoice attached.' : 'Attached — now type its invoice number in the box above and save. The number is what clears the "no eTIMS" warning.')
              : 'Attach the PDF, then type its invoice number above. The number is what clears the "no eTIMS" warning.'}
          </span>
        </div>
      )}
      {refReady && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
          {input('paymentRef', 'M-Pesa / bank code — proof the client paid', 'text')}
        </div>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
        {input('description', 'Description', 'text')}
        {input('notes', 'Notes', 'text')}
      </div>
      {order && (
        <p className="text-[11px] text-gray-600 mt-3">
          eTIMS invoice for this order should be for <strong>KES {money(orderFigures(
            split || (type === order.type ? order : applyRow(order, { id: order.rowId || 'preview', type })), settings).etimsShouldCover)}</strong>
          {type !== 'STOCK' && settings.treatDisbursementsAsPassThrough ? ' — your fee only, not the client\'s money.' : '.'}
          {ownerPin(settings) ? <> Issue it under your PIN <span className="font-mono">{ownerPin(settings)}</span>.</> : ''}
        </p>
      )}

      <label className="flex items-center gap-2 mt-3 text-[12px] font-bold text-gray-700">
        <input type="checkbox" checked={!!d.excluded} onChange={e => setD(p => ({ ...p, excluded: e.target.checked }))} />
        Personal, not business — leave it out of the tax figures
      </label>

      {order ? (
        <div ref={docsRef}>
        <TaxDocumentsBox
          key={docKind || 'default'}
          owner={{ orderKey: order.key }}
          docs={docs}
          missing={docHealth(type === order.type ? order : applyRow(order, { id: order.rowId || 'preview', type }), docs, paidKeys).missing}
          defaultKind={docKind || (type === 'SHIPPING_ONLY' ? 'agent_etims_invoice' : 'supplier_receipt')}
          canSave={docsReady}
          store={store}
          onAdded={onDocAdded}
          onDeleted={onDocDeleted}
        />
        </div>
      ) : (
        <p className="text-[11px] text-gray-400 mt-3">Save the order first, then attach its receipts and invoices.</p>
      )}
      {extras}

      {err && <p className="text-[12px] font-bold text-red-600 mt-3">{err}</p>}
      {!canSave && <p className="text-[12px] font-bold text-[#c77700] mt-3">Saving switches on once add_tax_tracker.sql has been run.</p>}
      <div className="flex flex-wrap gap-2 mt-4">
        <button disabled={!canSave || busy} onClick={save}
          className="px-5 py-2.5 rounded-xl bg-[#3D8593] text-white text-[11px] font-black uppercase tracking-wider disabled:opacity-40">
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button onClick={onClose} className="px-5 py-2.5 rounded-xl bg-white border border-neutral-200 text-[11px] font-black uppercase tracking-wider text-gray-500">
          Cancel
        </button>
        {order?.rowId && (
          <button disabled={!canSave || busy}
            onClick={() => { if (window.confirm(fromInvoice ? 'Clear the tax details for this invoice? The invoice itself stays.' : 'Delete this order?')) onDelete(order.rowId!); }}
            className="ml-auto px-4 py-2.5 rounded-xl text-[11px] font-black uppercase tracking-wider text-red-500 hover:bg-red-50 disabled:opacity-40">
            {fromInvoice ? 'Clear tax details' : 'Delete order'}
          </button>
        )}
      </div>
    </div>
  );
};

export default TaxOrdersPanel;
