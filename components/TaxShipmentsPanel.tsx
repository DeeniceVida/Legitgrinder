import React, { useEffect, useMemo, useState } from 'react';
import { Check, Plane, Plus, Ship, Trash2, X } from 'lucide-react';
import { TaxOrder } from '../utils/taxEngine';
import { TaxDocument, fmtDay } from '../utils/taxHealth';
import { ShipMode, ShipmentLink, TaxShipment, allocateShipment, orderShippingCostKsh, shipmentPapers } from '../utils/taxShipments';
import TaxDocumentsBox from './TaxDocumentsBox';
import type { TaxStore, TaxFocus } from './TaxTab';

/**
 * Admin → Tax → Shipments.
 *
 * His shipping agent clears goods in the agent's own name and bills him per
 * consignment, then gives a receipt when he pays. That invoice and receipt
 * are his import evidence. Each shipment lists the orders that travelled on
 * it, and its bill is shared out by CBM (sea) or kg (air) — or a typed amount.
 *
 * Shipments are evidence: they don't change the tax figures. The order itself
 * still says what the client paid and what is his fee.
 */

const money = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;
const numOrNull = (s: string) => { const v = String(s).replace(/[, ]/g, ''); if (v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : NaN; };
const show = (v?: number | null) => (v == null ? '' : String(v));

type Draft = {
  id?: string; date: string; agent: string; mode: ShipMode; cbm: string; weightKg: string; amountKsh: string;
  agentInvoiceRef: string; receiptRef: string; agentEtimsWithMyPin: boolean; notes: string;
  links: { orderKey: string; cbm: string; weightKg: string; overrideKsh: string }[];
};

const toDraft = (sh?: TaxShipment): Draft => sh ? {
  id: sh.id, date: sh.date, agent: sh.agent, mode: sh.mode, cbm: show(sh.cbm), weightKg: show(sh.weightKg), amountKsh: show(sh.amountKsh),
  agentInvoiceRef: sh.agentInvoiceRef || '', receiptRef: sh.receiptRef || '', agentEtimsWithMyPin: !!sh.agentEtimsWithMyPin, notes: sh.notes || '',
  links: sh.links.map(l => ({ orderKey: l.orderKey, cbm: show(l.cbm), weightKg: show(l.weightKg), overrideKsh: show(l.overrideKsh) })),
} : {
  date: new Date().toISOString().slice(0, 10), agent: '', mode: 'sea', cbm: '', weightKg: '', amountKsh: '',
  agentInvoiceRef: '', receiptRef: '', agentEtimsWithMyPin: false, notes: '', links: [],
};

const TaxShipmentsPanel: React.FC<{
  shipments: TaxShipment[];
  orders: TaxOrder[];
  year: number;
  ready: boolean;
  store: TaxStore;
  docs: TaxDocument[];
  onDocAdded: (d: TaxDocument) => void;
  onDocDeleted: (id: string) => void;
  onSaved: (sh: TaxShipment) => void;
  onDeleted: (id: string) => void;
  focus: TaxFocus;
  /** His KRA PIN, when set — shown next to the agent eTIMS check. */
  ownerPin?: string | null;
}> = ({ shipments, orders, year, ready, store, docs, onDocAdded, onDocDeleted, onSaved, onDeleted, focus, ownerPin }) => {
  const [editing, setEditing] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [agentOnly, setAgentOnly] = useState(true);

  const list = useMemo(() => shipments.filter(sh => sh.date.startsWith(`${year}-`)).sort((a, b) => b.date.localeCompare(a.date)), [shipments, year]);
  const byKey = useMemo(() => new Map(orders.map(o => [o.key, o])), [orders]);
  const agents = useMemo(() => [...new Set([...orders.map(o => o.shippingAgent), ...shipments.map(s => s.agent)].filter(Boolean) as string[])].sort(), [orders, shipments]);
  const label = (key: string) => { const o = byKey.get(key); return o ? `${o.invoiceNumber || fmtDay(o.date)} · ${o.clientName || 'no client name'}` : key; };

  useEffect(() => {
    if (!focus || focus.ref.kind !== 'shipment') return;
    const sh = shipments.find(s => s.id === (focus.ref as any).id);
    if (!sh) return;
    setErr(''); setEditing(toDraft(sh));
    requestAnimationFrame(() => setTimeout(() => document.getElementById('tax-shipment-editor')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const d = editing;
  const set = (patch: Partial<Draft>) => setEditing(p => (p ? { ...p, ...patch } : p));
  const setLink = (key: string, patch: Partial<Draft['links'][number]>) =>
    setEditing(p => (p ? { ...p, links: p.links.map(l => (l.orderKey === key ? { ...l, ...patch } : l)) } : p));

  // What the draft would share out, worked out live as he types.
  const preview = useMemo(() => {
    if (!d) return null;
    const links: ShipmentLink[] = d.links.map(l => ({
      orderKey: l.orderKey, cbm: numOrNull(l.cbm) ?? null, weightKg: numOrNull(l.weightKg) ?? null,
      overrideKsh: l.overrideKsh.trim() === '' ? null : numOrNull(l.overrideKsh),
    }));
    return allocateShipment({ mode: d.mode, amountKsh: numOrNull(d.amountKsh) || 0, links });
  }, [d]);

  const candidates = useMemo(() => {
    if (!d) return [];
    const linked = new Set(d.links.map(l => l.orderKey));
    const lo = `${Number(d.date.slice(0, 4)) - 1}-`;
    return orders
      .filter(o => !linked.has(o.key) && (o.date.startsWith(`${year}-`) || o.date.startsWith(lo)) && o.status !== 'cancelled' && !o.excluded)
      .filter(o => !(agentOnly && d.agent && o.shippingAgent) || o.shippingAgent === d.agent)
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [d, orders, year, agentOnly]);

  const save = async () => {
    if (!d) return;
    setErr('');
    const nums = { cbm: numOrNull(d.cbm), weightKg: numOrNull(d.weightKg), amountKsh: numOrNull(d.amountKsh) };
    if (Object.values(nums).some(v => Number.isNaN(v))) return setErr('One of the numbers isn\'t a number.');
    if (!d.date) return setErr('Give the shipment a date.');
    if (!nums.amountKsh) return setErr('Put in what the agent billed you.');
    const links: ShipmentLink[] = [];
    for (const l of d.links) {
      const v = { cbm: numOrNull(l.cbm), weightKg: numOrNull(l.weightKg), overrideKsh: numOrNull(l.overrideKsh) };
      if (Object.values(v).some(x => Number.isNaN(x))) return setErr(`A number on ${label(l.orderKey)} isn't a number.`);
      links.push({ orderKey: l.orderKey, ...v });
    }
    setBusy(true);
    try {
      const saved = await store.saveShipment({
        id: d.id, date: d.date, agent: d.agent.trim(), mode: d.mode, cbm: nums.cbm, weightKg: nums.weightKg, amountKsh: nums.amountKsh || 0,
        agentInvoiceRef: d.agentInvoiceRef.trim() || null, receiptRef: d.receiptRef.trim() || null,
        agentEtimsWithMyPin: d.agentEtimsWithMyPin, notes: d.notes.trim() || null, links,
      });
      onSaved(saved);
      setEditing(null);
    } catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (!d?.id || !window.confirm('Delete this shipment? Its list of orders and any papers attached to it go too. The orders themselves stay.')) return;
    setBusy(true); setErr('');
    try {
      for (const doc of docs.filter(x => x.shipmentId === d.id)) onDocDeleted(doc.id);
      await store.deleteShipment(d.id);
      onDeleted(d.id);
      setEditing(null);
    } catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const field = 'mt-1 w-full px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[12px] font-bold text-gray-800';
  const lab = 'text-[10px] font-black uppercase tracking-wider text-gray-400';
  const measureLabel = d?.mode === 'air' ? 'kg' : 'CBM';
  const draftPapers = d ? shipmentPapers({ id: d.id || '', agentInvoiceRef: d.agentInvoiceRef, receiptRef: d.receiptRef } as TaxShipment, docs) : null;

  return (
    <div className="bg-white rounded-2xl border border-neutral-100 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Ship className="w-4 h-4 text-[#3D8593]" />
            <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Shipments {year}</p>
          </div>
          <p className="text-[11px] text-gray-500 mt-1 max-w-2xl">
            Your agent clears goods in their own name, so their invoice for each consignment and the receipt when you paid are your import evidence.
            Link the orders that travelled on it; the bill is shared out by CBM (sea) or kg (air).
          </p>
        </div>
        <button disabled={!ready} onClick={() => { setErr(''); setEditing(toDraft()); }}
          className="px-3 py-2 rounded-xl bg-[#0f1a1c] text-white text-[10px] font-black uppercase tracking-wider hover:bg-[#3D8593] flex items-center gap-1.5 disabled:opacity-40">
          <Plus className="w-3.5 h-3.5" /> Shipment
        </button>
      </div>
      {!ready && <p className="text-[12px] font-bold text-[#c77700] mt-3">Shipments switch on once add_tax_shipments.sql has been run in Supabase.</p>}

      {list.length > 0 && (
        <div className="overflow-x-auto mt-4">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="text-left text-[9px] font-black uppercase tracking-widest text-gray-400 border-b border-neutral-100">
                <th className="py-2 pr-3">Date</th><th className="py-2 pr-3">Agent</th><th className="py-2 pr-3">Size</th>
                <th className="py-2 pr-3 text-right">Bill</th><th className="py-2 pr-3">Orders</th><th className="py-2">Papers</th>
              </tr>
            </thead>
            <tbody>
              {list.map(sh => {
                const p = shipmentPapers(sh, docs);
                const a = allocateShipment(sh);
                return (
                  <tr key={sh.id} onClick={() => { setErr(''); setEditing(toDraft(sh)); }} className="border-b border-neutral-50 hover:bg-neutral-50 cursor-pointer">
                    <td className="py-2.5 pr-3 whitespace-nowrap text-gray-500">{fmtDay(sh.date)}</td>
                    <td className="py-2.5 pr-3 font-bold text-gray-800">
                      <span className="inline-flex items-center gap-1.5">{sh.mode === 'air' ? <Plane className="w-3.5 h-3.5 text-gray-400" /> : <Ship className="w-3.5 h-3.5 text-gray-400" />}{sh.agent || '—'}</span>
                    </td>
                    <td className="py-2.5 pr-3 text-gray-600 whitespace-nowrap">{sh.mode === 'air' ? (sh.weightKg ? `${sh.weightKg} kg` : '—') : (sh.cbm ? `${sh.cbm} CBM` : '—')}</td>
                    <td className="py-2.5 pr-3 text-right font-bold text-gray-800">{money(sh.amountKsh)}</td>
                    <td className="py-2.5 pr-3 text-gray-600">
                      {sh.links.length}
                      {a.unallocated > 0 && <span className="block text-[10px] text-[#c77700]">{money(a.unallocated)} not shared out</span>}
                    </td>
                    <td className="py-2.5 whitespace-nowrap">
                      <Paper ok={p.invoice} text="invoice" /> <Paper ok={p.receipt} text="receipt" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {ready && list.length === 0 && !d && <p className="text-[12px] text-gray-400 mt-4">No shipments for {year} yet. Add one each time your agent bills you for a consignment.</p>}

      {d && preview && (
        <div id="tax-shipment-editor" className="mt-5 rounded-2xl bg-neutral-50/60 border border-neutral-200 p-4">
          <div className="flex items-center justify-between">
            <p className="text-[12px] font-black text-gray-800">{d.id ? 'Shipment' : 'New shipment'}</p>
            <button onClick={() => setEditing(null)} className="p-1 rounded-lg hover:bg-white"><X className="w-4 h-4 text-gray-400" /></button>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3">
            <label className="block"><span className={lab}>Date billed</span><input type="date" className={field} value={d.date} onChange={e => set({ date: e.target.value })} /></label>
            <label className="block"><span className={lab}>Agent</span>
              <input list="tax-ship-agents" className={field} value={d.agent} onChange={e => set({ agent: e.target.value })} placeholder="Who shipped it" />
              <datalist id="tax-ship-agents">{agents.map(a => <option key={a} value={a} />)}</datalist>
            </label>
            <label className="block"><span className={lab}>By</span>
              <select className={field} value={d.mode} onChange={e => set({ mode: e.target.value as ShipMode })}>
                <option value="sea">Sea — shared by CBM</option><option value="air">Air — shared by kg</option>
              </select>
            </label>
            <label className="block"><span className={lab}>Agent's bill (KES)</span><input inputMode="decimal" className={field} value={d.amountKsh} onChange={e => set({ amountKsh: e.target.value })} /></label>
            <label className="block"><span className={lab}>Total CBM</span><input inputMode="decimal" className={field} value={d.cbm} onChange={e => set({ cbm: e.target.value })} /></label>
            <label className="block"><span className={lab}>Total kg</span><input inputMode="decimal" className={field} value={d.weightKg} onChange={e => set({ weightKg: e.target.value })} /></label>
            <label className="block"><span className={lab}>Agent invoice no.</span><input className={field} value={d.agentInvoiceRef} onChange={e => set({ agentInvoiceRef: e.target.value })} /></label>
            <label className="block"><span className={lab}>Receipt no.</span><input className={field} value={d.receiptRef} onChange={e => set({ receiptRef: e.target.value })} /></label>
          </div>
          <label className="flex items-center gap-2 mt-3 text-[12px] font-bold text-gray-700">
            <input type="checkbox" checked={d.agentEtimsWithMyPin} onChange={e => set({ agentEtimsWithMyPin: e.target.checked })} />
            The agent gave an eTIMS invoice with my KRA PIN{ownerPin ? <span className="font-mono text-gray-400">({ownerPin})</span> : null} <span className="font-medium text-gray-400">(nice to have, not required)</span>
          </label>
          <label className="block mt-3"><span className={lab}>Notes</span><input className={field} value={d.notes} onChange={e => set({ notes: e.target.value })} /></label>

          {/* Orders on this shipment */}
          <div className="mt-5">
            <p className={lab}>Orders on this shipment</p>
            {d.links.length > 0 && (
              <div className="overflow-x-auto mt-2">
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="text-left text-[9px] font-black uppercase tracking-widest text-gray-400">
                      <th className="py-1 pr-3">Order</th><th className="py-1 pr-3 w-24">{measureLabel}</th>
                      <th className="py-1 pr-3 w-32">Or type KES</th><th className="py-1 pr-3 text-right">Share of bill</th><th className="py-1 w-8" />
                    </tr>
                  </thead>
                  <tbody>
                    {d.links.map(l => {
                      const line = preview.lines.find(x => x.orderKey === l.orderKey);
                      return (
                        <tr key={l.orderKey} className="border-t border-neutral-100">
                          <td className="py-1.5 pr-3 font-bold text-gray-800 truncate max-w-[240px]">{label(l.orderKey)}</td>
                          <td className="py-1.5 pr-3">
                            <input inputMode="decimal" className="w-full px-2 py-1.5 rounded-lg bg-white border border-neutral-200 text-[12px] font-bold"
                              value={d.mode === 'air' ? l.weightKg : l.cbm}
                              onChange={e => setLink(l.orderKey, d.mode === 'air' ? { weightKg: e.target.value } : { cbm: e.target.value })} />
                          </td>
                          <td className="py-1.5 pr-3">
                            <input inputMode="decimal" placeholder="—" className="w-full px-2 py-1.5 rounded-lg bg-white border border-neutral-200 text-[12px] font-bold"
                              value={l.overrideKsh} onChange={e => setLink(l.orderKey, { overrideKsh: e.target.value })} />
                          </td>
                          <td className="py-1.5 pr-3 text-right whitespace-nowrap">
                            <span className="font-bold text-gray-800">{money(line?.shareKsh || 0)}</span>
                            <span className="block text-[10px] text-gray-400">
                              {line?.basis === 'override' ? 'typed' : line?.basis === 'even' ? 'split evenly' : line?.basis === 'missing' ? `add ${measureLabel}` : `by ${measureLabel}`}
                            </span>
                            {(() => {
                              const o = byKey.get(l.orderKey); const rec = o ? orderShippingCostKsh(o) : null;
                              return rec != null && rec > 0 && line && Math.abs(rec - line.shareKsh) > 1
                                ? <span className="block text-[10px] font-bold text-[#c77700]">order says {money(rec)}</span> : null;
                            })()}
                          </td>
                          <td className="py-1.5">
                            <button onClick={() => set({ links: d.links.filter(x => x.orderKey !== l.orderKey) })} className="p-1 rounded-lg hover:bg-white">
                              <X className="w-3.5 h-3.5 text-gray-400" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3 mt-2">
              <select className="px-3 py-2 rounded-xl bg-white border border-neutral-200 text-[12px] font-bold text-gray-700 max-w-full" value=""
                onChange={e => e.target.value && set({ links: [...d.links, { orderKey: e.target.value, cbm: '', weightKg: '', overrideKsh: '' }] })}>
                <option value="">+ Add an order ({candidates.length})</option>
                {candidates.map(o => <option key={o.key} value={o.key}>{label(o.key)}{o.shippingAgent ? ` — ${o.shippingAgent}` : ''}</option>)}
              </select>
              {d.agent && agents.includes(d.agent) && (
                <label className="flex items-center gap-2 text-[11px] font-bold text-gray-500">
                  <input type="checkbox" checked={agentOnly} onChange={e => setAgentOnly(e.target.checked)} />
                  Only orders marked {d.agent} (and unmarked ones)
                </label>
              )}
            </div>

            <div className="mt-3 text-[11px] space-y-1">
              <p className="text-gray-600">
                Shared out <strong>{money(preview.allocated)}</strong> of {money(numOrNull(d.amountKsh) || 0)}.
                {preview.unallocated > 0 && <span className="text-[#c77700] font-bold"> {money(preview.unallocated)} not shared to any order yet.</span>}
                {preview.overAllocated > 0 && <span className="text-red-600 font-bold"> Typed amounts are {money(preview.overAllocated)} more than the bill.</span>}
              </p>
              {preview.splitEvenly && <p className="text-[#c77700] font-bold">No order has a {measureLabel} yet, so the bill is split evenly — add them to be exact.</p>}
              {preview.missingMeasure > 0 && <p className="text-[#c77700] font-bold">{preview.missingMeasure} order{preview.missingMeasure === 1 ? ' has' : 's have'} no {measureLabel}, so get nothing yet.</p>}
              <p className="text-gray-400">A shipment is paperwork: it doesn't change your tax figures. Where an order's own shipping cost differs from its share here, it says so — fix whichever is wrong.</p>
            </div>
          </div>

          {d.id ? (
            <TaxDocumentsBox
              owner={{ shipmentId: d.id }}
              docs={docs.filter(x => x.shipmentId === d.id)}
              missing={draftPapers ? [!draftPapers.invoice && "Shipping agent's invoice", !draftPapers.receipt && "Shipping agent's receipt"].filter(Boolean) as string[] : []}
              defaultKind={draftPapers && draftPapers.invoice ? 'agent_receipt' : 'agent_invoice'}
              canSave={ready}
              store={store}
              onAdded={onDocAdded}
              onDeleted={onDocDeleted}
            />
          ) : <p className="text-[11px] text-gray-400 mt-4">Save the shipment first, then attach the agent's invoice and receipt.</p>}

          {err && <p className="text-[12px] font-bold text-red-600 mt-3">{err}</p>}
          <div className="flex flex-wrap gap-2 mt-4">
            <button disabled={!ready || busy} onClick={save}
              className="px-5 py-2.5 rounded-xl bg-[#3D8593] text-white text-[11px] font-black uppercase tracking-wider disabled:opacity-40">{busy ? 'Saving…' : 'Save'}</button>
            <button onClick={() => setEditing(null)} className="px-5 py-2.5 rounded-xl bg-white border border-neutral-200 text-[11px] font-black uppercase tracking-wider text-gray-500">Cancel</button>
            {d.id && (
              <button disabled={!ready || busy} onClick={remove}
                className="ml-auto px-4 py-2.5 rounded-xl text-[11px] font-black uppercase tracking-wider text-red-500 hover:bg-red-50 flex items-center gap-1.5 disabled:opacity-40">
                <Trash2 className="w-3.5 h-3.5" /> Delete
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

const Paper: React.FC<{ ok: boolean; text: string }> = ({ ok, text }) => (
  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black ${ok ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-[#c77700]'}`}>
    {ok ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />}{text}
  </span>
);

export default TaxShipmentsPanel;
