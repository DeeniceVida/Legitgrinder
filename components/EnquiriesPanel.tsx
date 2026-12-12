import React, { useEffect, useMemo, useState } from 'react';
import { MessageCircle, Check, X, RefreshCcw, AlertTriangle, Clock } from 'lucide-react';
import { Invoice, Product } from '../types';
import { updateProduct, recordShopSale } from '../services/supabaseData';
import { optionIndexesFromLabel, deductionPatch } from '../utils/stockDeduction';
import { answeredAlready } from '../utils/enquiryMatch';
import {
  ProductEnquiry, fetchProductEnquiries, setEnquiryOutcome, deleteEnquiry,
  ageHours, needsFollowUp, saleInvoiceOf, moneyMissing, noteForInvoice,
} from '../services/enquiries';

/**
 * Admin → Stock → WhatsApp enquiries.
 *
 * Every "Order via WhatsApp" tap lands here. Answering "Bought" takes the
 * pieces off stock — including the specific variant when one was chosen — so
 * the shop stops offering something that has already gone, AND records the
 * money as a paid invoice. "No sale" closes it and leaves stock alone.
 *
 * The money half was missing for months: stock moved, the shop was right, and
 * every shilling of it was invisible to Reports, because only invoices count
 * as revenue and this path never wrote one. A sale off the shelf is the most
 * profitable kind he makes — the whole margin is his — so it was exactly the
 * wrong thing to leave uncounted.
 *
 * Anything over a day old is surfaced as needing an answer, because an
 * unanswered enquiry is exactly how stock goes wrong.
 */

interface Props {
  products: Product[];
  /** So a tap that has already been paid for stops asking to be answered. */
  invoices: Invoice[];
  onProductsChanged: () => void;
  /** Answering one changes the dashboard's own counts and best-seller table. */
  onChanged?: () => void;
}

const EnquiriesPanel: React.FC<Props> = ({ products, invoices, onProductsChanged, onChanged }) => {
  const [enquiries, setEnquiries] = useState<ProductEnquiry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  /** The enquiry being turned into a sale, and what is being typed about it. */
  const [sale, setSale] = useState<{ id: string; name: string; amount: string; cost: string } | null>(null);

  const load = () => {
    setLoading(true);
    fetchProductEnquiries()
      .then(setEnquiries)
      .catch(() => setError('Could not load enquiries'))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const open = useMemo(() => enquiries.filter(e => e.status === 'open'), [enquiries]);
  const resolved = useMemo(() => enquiries.filter(e => e.status !== 'open'), [enquiries]);
  const chase = open.filter(needsFollowUp);

  /**
   * Taps that have already been paid for. He should not be asked about a sale
   * the books already know about — see utils/enquiryMatch.
   */
  const settled = useMemo(() => answeredAlready(enquiries, invoices), [enquiries, invoices]);

  /**
   * Clear the lot in one press. Stock is NOT touched: whatever took the money
   * — checkout, or recording the sale himself — already took the pieces off.
   * Deducting again here would quietly sell him short.
   */
  const clearSettled = async () => {
    setBusy('settled');
    setError(null);
    for (const { enquiry, sale: inv } of settled) {
      const res = await setEnquiryOutcome(
        enquiry.id, 'bought', true, noteForInvoice(enquiry.adminNotes, inv.invoiceNumber));
      if (!res.success) { setError('Could not clear them all — try again.'); break; }
      setEnquiries(prev => prev.map(x => x.id === enquiry.id
        ? { ...x, status: 'bought', stockAdjusted: true, adminNotes: noteForInvoice(x.adminNotes, inv.invoiceNumber) }
        : x));
    }
    setBusy(null);
    onChanged?.();
  };

  /**
    * Take this enquiry's pieces off the shelf, by the same rules a walk-in
    * sale uses — see utils/stockDeduction. It used to match options by name
    * here, which took a piece off BOTH of the two identically named racks.
    */
  const deductStock = async (e: ProductEnquiry): Promise<string | null> => {
    const product = products.find(p => p.id === e.productId);
    if (!product) return 'That product no longer exists, so stock was left alone.';

    const patch = deductionPatch(product, optionIndexesFromLabel(product, e.variant), e.quantity || 1);
    const res = await updateProduct(product.id, patch);
    return res.success ? null : 'Stock could not be updated.';
  };

  const markLost = async (e: ProductEnquiry) => {
    setBusy(e.id); setError(null);
    const res = await setEnquiryOutcome(e.id, 'lost', e.stockAdjusted);
    setBusy(null);
    if (!res.success) { setError(res.error || 'Could not save that.'); return; }
    setEnquiries(prev => prev.map(x => (x.id === e.id ? { ...x, status: 'lost' } : x)));
    onChanged?.();
  };

  /** Open the form, with the quoted price already filled in. */
  const startSale = (e: ProductEnquiry) => {
    setError(null);
    setSale({
      id: e.id,
      name: '',
      amount: e.unitPriceKES ? String(e.unitPriceKES * (e.quantity || 1)) : '',
      cost: '',
    });
  };

  /**
   * Stock off the shelf, money on the books, enquiry closed — in that order.
   * If the invoice fails after stock has moved we stop and say so rather than
   * closing the enquiry, so the sale stays in front of him until it is whole.
   */
  const confirmSale = async () => {
    if (!sale) return;
    const e = enquiries.find(x => x.id === sale.id);
    if (!e) return;

    const received = Math.round(Number(sale.amount) || 0);
    if (received <= 0) { setError('Type the amount you received.'); return; }
    const cost = sale.cost.trim() === '' ? undefined : Math.round(Number(sale.cost) || 0);

    setBusy(e.id); setError(null);
    let adjusted = e.stockAdjusted;

    if (!adjusted) {
      const problem = await deductStock(e);
      if (problem) { setError(problem); setBusy(null); return; }
      adjusted = true;
      onProductsChanged();
    }

    const res = await recordShopSale({
      clientName: sale.name,
      productName: [e.productName, e.variant].filter(Boolean).join(' — '),
      quantity: e.quantity,
      receivedKES: received,
      costKES: cost,
    });
    if (!res.success || !res.invoiceNumber) {
      setError(res.error || 'The money was not recorded. The stock has already been taken off.');
      setBusy(null);
      return;
    }

    const notes = noteForInvoice(e.adminNotes, res.invoiceNumber);
    const saved = await setEnquiryOutcome(e.id, 'bought', adjusted, notes);
    setBusy(null);
    if (!saved.success) { setError(saved.error || 'Could not save that.'); return; }

    setEnquiries(prev => prev.map(x => (x.id === e.id
      ? { ...x, status: 'bought' as const, stockAdjusted: adjusted, adminNotes: notes }
      : x)));
    setSale(null);
    onChanged?.();
  };

  const reopen = async (e: ProductEnquiry) => {
    setBusy(e.id);
    await setEnquiryOutcome(e.id, 'open');
    setBusy(null);
    setEnquiries(prev => prev.map(x => (x.id === e.id ? { ...x, status: 'open' } : x)));
    onChanged?.();
  };

  const remove = async (e: ProductEnquiry) => {
    setBusy(e.id);
    await deleteEnquiry(e.id);
    setBusy(null);
    setEnquiries(prev => prev.filter(x => x.id !== e.id));
    onChanged?.();
  };

  const age = (e: ProductEnquiry) => {
    const h = ageHours(e);
    if (h < 1) return 'just now';
    if (h < 24) return `${Math.floor(h)}h ago`;
    const d = Math.floor(h / 24);
    return `${d} day${d === 1 ? '' : 's'} ago`;
  };

  const field = 'w-full px-3 py-2.5 rounded-xl border border-neutral-200 text-sm font-bold text-gray-900 focus:outline-none focus:border-[#3D8593]';
  const lbl = 'text-[9px] font-black uppercase tracking-widest text-gray-400 mb-1 block';
  const digits = (v: string) => v.replace(/[^0-9]/g, '');

  const saleForm = (e: ProductEnquiry) => {
    if (!sale || sale.id !== e.id) return null;
    const earns = Math.max(0, (Number(sale.amount) || 0) - (Number(sale.cost) || 0));
    return (
      <div className="w-full mt-1 pt-4 border-t border-neutral-100">
        <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-3">Record the sale</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className={lbl}>Who bought it</label>
            <input className={field} value={sale.name} placeholder="Name or phone"
              onChange={ev => setSale(v => v && ({ ...v, name: ev.target.value }))} />
          </div>
          <div>
            <label className={lbl}>Amount received</label>
            <input className={field} inputMode="numeric" value={sale.amount} placeholder="KES"
              onChange={ev => setSale(v => v && ({ ...v, amount: digits(ev.target.value) }))} />
          </div>
          <div>
            <label className={lbl}>What it cost you <span className="text-neutral-300 font-bold normal-case tracking-normal">— optional</span></label>
            <input className={field} inputMode="numeric" value={sale.cost} placeholder="KES"
              onChange={ev => setSale(v => v && ({ ...v, cost: digits(ev.target.value) }))} />
          </div>
        </div>
        <p className="text-[11px] font-medium text-gray-400 mt-2.5 leading-relaxed">
          This writes a paid invoice, so the money shows up in Reports.{' '}
          {sale.cost
            ? <span className="text-emerald-600 font-bold">You earned KES {earns.toLocaleString()} on this one.</span>
            : 'Add what it cost you and your earnings are counted too.'}
        </p>
        <div className="flex items-center gap-2 mt-3">
          <button onClick={confirmSale} disabled={busy === e.id}
            className="px-5 py-2.5 rounded-xl bg-emerald-500 text-white text-[10px] font-black uppercase tracking-widest hover:bg-emerald-600 transition-colors disabled:opacity-40">
            {busy === e.id ? 'Recording…' : e.stockAdjusted ? 'Record the money' : `Record sale — take ${e.quantity} off`}
          </button>
          <button onClick={() => setSale(null)} disabled={busy === e.id}
            className="px-4 py-2.5 rounded-xl border border-neutral-200 text-gray-500 text-[10px] font-black uppercase tracking-widest hover:bg-neutral-50 transition-colors disabled:opacity-40">
            Cancel
          </button>
        </div>
      </div>
    );
  };

  const row = (e: ProductEnquiry) => (
    <div key={e.id} className={`p-4 rounded-2xl border flex flex-wrap items-center gap-4 ${needsFollowUp(e) ? 'border-amber-200 bg-amber-50/60' : 'border-neutral-100 bg-white'}`}>
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-sm font-black text-gray-900 tracking-tight truncate">{e.productName}</p>
        <p className="text-[11px] font-bold text-gray-500 mt-0.5">
          {e.variant || 'No option chosen'} · {e.quantity} pc{e.quantity === 1 ? '' : 's'}
          {e.unitPriceKES ? ` · KES ${(e.unitPriceKES * e.quantity).toLocaleString()}` : ''}
        </p>
        <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-1 flex items-center gap-1.5">
          <Clock className="w-3 h-3" /> {age(e)}
          {e.stockAdjusted && <span className="text-emerald-600">· stock deducted</span>}
        </p>
      </div>

      {e.status === 'open' ? (
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => startSale(e)}
            disabled={busy === e.id || sale?.id === e.id}
            className="px-4 py-2.5 rounded-xl bg-emerald-500 text-white text-[10px] font-black uppercase tracking-widest hover:bg-emerald-600 transition-colors disabled:opacity-40"
          >
            <Check className="w-3.5 h-3.5 inline mr-1" /> Bought — take {e.quantity} off
          </button>
          <button
            onClick={() => markLost(e)}
            disabled={busy === e.id}
            className="px-4 py-2.5 rounded-xl border border-neutral-200 text-gray-500 text-[10px] font-black uppercase tracking-widest hover:bg-neutral-50 transition-colors disabled:opacity-40"
          >
            No sale
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2 shrink-0">
          <span className={`px-3 py-1.5 rounded-full text-[9px] font-black uppercase tracking-widest ${e.status === 'bought' ? 'bg-emerald-50 text-emerald-600' : 'bg-neutral-100 text-gray-400'}`}>
            {e.status === 'bought' ? 'Bought' : 'No sale'}
          </span>
          {saleInvoiceOf(e) && (
            <span className="text-[9px] font-black uppercase tracking-widest text-gray-400" title="The invoice that recorded this money">
              {saleInvoiceOf(e)}
            </span>
          )}
          {moneyMissing(e) && (
            <button onClick={() => startSale(e)} disabled={busy === e.id || sale?.id === e.id}
              className="px-3 py-1.5 rounded-full bg-amber-50 text-[#b4740f] text-[9px] font-black uppercase tracking-widest hover:bg-amber-100 transition-colors disabled:opacity-40">
              Money not recorded — add it
            </button>
          )}
          <button onClick={() => reopen(e)} disabled={busy === e.id}
            className="text-[9px] font-black uppercase tracking-widest text-gray-400 hover:text-[#3D8593] transition-colors">
            Reopen
          </button>
          <button onClick={() => remove(e)} disabled={busy === e.id}
            className="p-1.5 rounded-lg text-gray-300 hover:text-rose-500 transition-colors" title="Delete">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {saleForm(e)}
    </div>
  );

  return (
    <div className="bg-white rounded-2xl border border-neutral-100 overflow-hidden">
      <div className="px-6 py-4 border-b border-neutral-50 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="w-9 h-9 rounded-xl bg-[#25D366]/10 text-[#1eb955] flex items-center justify-center">
            <MessageCircle className="w-4 h-4" />
          </span>
          <div>
            <h3 className="text-sm font-black text-gray-900 tracking-tight">
              WhatsApp enquiries {open.length > 0 && <span className="text-gray-400 font-bold">({open.length} open)</span>}
            </h3>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-0.5">
              Answer these and your stock stays right
            </p>
          </div>
        </div>
        <button onClick={load} className="w-9 h-9 rounded-xl border border-neutral-200 flex items-center justify-center text-gray-400 hover:text-[#3D8593] hover:border-[#3D8593] transition-colors" title="Reload">
          <RefreshCcw className="w-3.5 h-3.5" />
        </button>
      </div>

      {settled.length > 0 && (
        <div className="mx-6 mt-6 rounded-2xl border-2 border-emerald-500 overflow-hidden">
          <div className="bg-emerald-50 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[12px] font-black text-emerald-900 uppercase tracking-widest">
                {settled.length === 1 ? 'One of these has already been paid for' : `${settled.length} of these have already been paid for`}
              </p>
              <p className="text-[11px] font-bold text-emerald-700 mt-1">
                No need to answer them — the money is already recorded.
              </p>
            </div>
            <button
              onClick={clearSettled}
              disabled={busy === 'settled'}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-[10px] font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-40"
            >
              {busy === 'settled' ? 'Clearing…' : `Clear ${settled.length}`}
            </button>
          </div>
          <div className="bg-white divide-y divide-emerald-50">
            {settled.map(({ enquiry, sale: inv }) => (
              <div key={enquiry.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12px] font-bold text-gray-500 min-w-0 truncate">
                  {enquiry.variant || enquiry.productName} · asked {age(enquiry)}
                </p>
                <p className="text-[11px] font-black text-emerald-600 shrink-0">
                  paid · {inv.invoiceNumber}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="p-6 space-y-3">
        {error && (
          <div className="flex items-start gap-3 bg-rose-50 border border-rose-100 rounded-xl p-4">
            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
            <p className="text-sm font-medium text-rose-900">{error}</p>
          </div>
        )}

        {chase.length > 0 && (
          <div className="flex items-start gap-3 bg-amber-50 border border-amber-100 rounded-xl p-4">
            <AlertTriangle className="w-4 h-4 text-[#FF9900] shrink-0 mt-0.5" />
            <p className="text-[12px] font-medium text-amber-900/80 leading-relaxed">
              <strong>{chase.length} enquir{chase.length === 1 ? 'y has' : 'ies have'} been waiting over a day.</strong> Until
              you answer, anything already sold is still on sale in the shop.
            </p>
          </div>
        )}

        {loading ? (
          <p className="text-sm text-gray-400 font-medium">Loading…</p>
        ) : !enquiries.length ? (
          <p className="text-sm text-gray-400 font-medium">
            Nothing yet. Enquiries appear here the moment a shopper taps “Order via WhatsApp”.
            {' '}If you’ve just added the feature, run <code>add_product_enquiries.sql</code> first.
          </p>
        ) : (
          <>
            {open.length === 0 && <p className="text-sm text-gray-400 font-medium">All answered — nothing waiting on you.</p>}
            {open.map(row)}

            {resolved.length > 0 && (
              <button
                onClick={() => setShowResolved(s => !s)}
                className="text-[10px] font-black uppercase tracking-widest text-gray-400 hover:text-[#3D8593] transition-colors pt-2"
              >
                {showResolved ? 'Hide' : 'Show'} {resolved.length} answered
              </button>
            )}
            {showResolved && resolved.map(row)}
          </>
        )}
      </div>
    </div>
  );
};

export default EnquiriesPanel;
