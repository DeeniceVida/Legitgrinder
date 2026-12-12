import React, { useMemo, useState } from 'react';
import { ShoppingBag, TrendingUp, AlertTriangle, Plus } from 'lucide-react';
import { Invoice, Product } from '../types';
import { collectedKES, feeEarnedKES } from '../utils/invoiceMoney';
import { shopSalesOf } from '../utils/shopSale';
import RecordSaleForm from './RecordSaleForm';

/**
 * Admin → Sold Stock.
 *
 * Everything sold off the shelf, kept out of Order Control because none of it
 * is an order in progress — there is nothing to ship, track or chase. What
 * matters here is only what came in and what was kept.
 *
 * Earnings show only where the cost was typed in when the sale was recorded.
 * A blank is left blank rather than guessed: a made-up margin is worse than an
 * obvious gap, and the gap is the prompt to fill it in.
 */

const money = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;
const monthKey = (inv: Invoice) => (inv.createdAt || inv.date || '').slice(0, 7);
const monthName = (key: string) =>
  key ? new Date(`${key}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : 'Undated';

const SoldStockTab: React.FC<{
  invoices: Invoice[];
  products: Product[];
  /** Reload stock and invoices after a sale is recorded. */
  onRecorded: () => void;
}> = ({ invoices, products, onRecorded }) => {
  const [recording, setRecording] = useState(false);
  const sales = useMemo(
    () => shopSalesOf(invoices, products).sort((a, b) =>
      (b.createdAt || b.date || '').localeCompare(a.createdAt || a.date || '')),
    [invoices, products]);

  const thisKey = new Date().toISOString().slice(0, 7);
  const [openMonth, setOpenMonth] = useState<string | null>(null);

  const months = useMemo(() => {
    const map = new Map<string, Invoice[]>();
    for (const s of sales) {
      const k = monthKey(s);
      map.set(k, [...(map.get(k) || []), s]);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [sales]);

  const sum = (list: Invoice[], f: (i: Invoice) => number) => list.reduce((t, i) => t + f(i), 0);
  const thisMonth = sales.filter(s => monthKey(s) === thisKey);
  const noCost = sales.filter(s => feeEarnedKES(s) <= 0);

  const tile = (label: string, value: string, sub: string, accent?: string) => (
    <div className="bg-white rounded-2xl border border-neutral-100 p-5">
      <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">{label}</p>
      <p className={`text-3xl font-black tracking-tighter mt-2 ${accent || 'text-gray-900'}`}>{value}</p>
      <p className="text-[11px] font-bold text-gray-400 mt-1">{sub}</p>
    </div>
  );

  return (
    <div className="space-y-8 animate-in fade-in duration-700">
      <div className="flex flex-wrap justify-between items-end gap-4 px-1">
        <div>
          <h2 className="text-3xl font-black text-gray-900 tracking-tighter uppercase italic">
            Sold <span className="text-[#3D8593]">Stock</span>
          </h2>
          <p className="text-[11px] font-bold text-gray-400 mt-1.5 max-w-xl leading-relaxed">
            Everything sold out of your own stock — in person, over WhatsApp, or paid for on the website.
            Every one takes the stock down and counts in Reports like any other money.
          </p>
        </div>
        {!recording && (
          <button
            onClick={() => setRecording(true)}
            className="px-6 py-3 rounded-2xl bg-[#0f1a1c] text-white text-[10px] font-black uppercase tracking-widest hover:bg-[#3D8593] transition-colors flex items-center gap-2 shadow-lg"
          >
            <Plus className="w-4 h-4" /> Record a sale
          </button>
        )}
      </div>

      {recording && (
        <RecordSaleForm
          products={products}
          onRecorded={onRecorded}
          onClose={() => setRecording(false)}
        />
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {tile('This month', money(sum(thisMonth, collectedKES)),
          `${thisMonth.length} sale${thisMonth.length === 1 ? '' : 's'}`, 'text-[#3D8593]')}
        {tile('All time', money(sum(sales, collectedKES)),
          `${sales.length} sale${sales.length === 1 ? '' : 's'}`)}
        {/* An unknown margin shows as a dash, never as zero — zero reads as
            "you earned nothing", which is a different and much worse claim. */}
        {tile('You kept, this month',
          sum(thisMonth, feeEarnedKES) > 0 ? money(sum(thisMonth, feeEarnedKES)) : '—',
          sum(thisMonth, feeEarnedKES) <= 0 ? 'no costs recorded yet this month'
            : thisMonth.every(s => feeEarnedKES(s) > 0) ? 'after what the stock cost you'
            : 'only where a cost was typed in',
          sum(thisMonth, feeEarnedKES) > 0 ? 'text-emerald-600' : 'text-gray-300')}
      </div>

      {noCost.length > 0 && (
        <div className="flex items-start gap-3 bg-amber-50 border border-amber-100 rounded-2xl p-4">
          <AlertTriangle className="w-4 h-4 text-[#FF9900] shrink-0 mt-0.5" />
          <p className="text-[12px] font-medium text-amber-900/80 leading-relaxed">
            <strong>{noCost.length} sale{noCost.length === 1 ? '' : 's'} with no cost recorded.</strong> The money is
            counted, but not what you kept on it. Open the order in Orders &amp; Invoices and put the buying price in,
            and your earnings fill in too.
          </p>
        </div>
      )}

      {sales.length === 0 ? (
        <div className="bg-white rounded-2xl border border-neutral-100 p-10 text-center">
          <span className="w-12 h-12 rounded-2xl bg-neutral-50 text-gray-300 flex items-center justify-center mx-auto mb-4">
            <ShoppingBag className="w-5 h-5" />
          </span>
          <p className="text-sm font-bold text-gray-900">Nothing sold off the shelf yet.</p>
          <p className="text-[12px] font-medium text-gray-400 mt-1.5 max-w-sm mx-auto leading-relaxed">
            Press <strong className="text-gray-600">Record a sale</strong> when you sell something in person, or mark a
            WhatsApp enquiry as bought in Stock. Either way the pieces come off and the money goes into Reports.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {months.map(([key, list]) => {
            const shown = openMonth === key || key === thisKey || months.length === 1;
            return (
              <div key={key} className="bg-white rounded-2xl border border-neutral-100 overflow-hidden">
                <button
                  onClick={() => setOpenMonth(shown && openMonth === key ? null : key)}
                  className="w-full px-6 py-4 flex items-center justify-between gap-4 border-b border-neutral-50 text-left"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-9 h-9 rounded-xl bg-[#3D8593]/10 text-[#3D8593] flex items-center justify-center shrink-0">
                      <TrendingUp className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-black text-gray-900 tracking-tight truncate">{monthName(key)}</p>
                      <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-0.5">
                        {list.length} sale{list.length === 1 ? '' : 's'}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-lg font-black text-gray-900 tracking-tighter">{money(sum(list, collectedKES))}</p>
                    {sum(list, feeEarnedKES) > 0 && (
                      <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">
                        kept {money(sum(list, feeEarnedKES))}
                      </p>
                    )}
                  </div>
                </button>

                {shown && (
                  <div className="divide-y divide-neutral-50">
                    {list.map(s => {
                      const kept = feeEarnedKES(s);
                      return (
                        <div key={s.invoiceNumber} className="px-6 py-4 flex flex-wrap items-center gap-4">
                          <div className="min-w-0 flex-1 basis-64">
                            <p className="text-sm font-bold text-gray-900 tracking-tight truncate">{s.productName}</p>
                            <p className="text-[11px] font-bold text-gray-400 mt-0.5">
                              {(s.createdAt || s.date || '').slice(0, 10)} · {s.clientName}
                              {(s.quantity || 1) > 1 ? ` · ${s.quantity} pcs` : ''}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="text-sm font-black text-gray-900">{money(collectedKES(s))}</p>
                            <p className={`text-[10px] font-black uppercase tracking-widest ${kept > 0 ? 'text-emerald-600' : 'text-gray-300'}`}>
                              {kept > 0 ? `kept ${money(kept)}` : 'cost not recorded'}
                            </p>
                          </div>
                          <span className="text-[9px] font-black uppercase tracking-widest text-gray-300 shrink-0 w-20 text-right">
                            {s.invoiceNumber}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default SoldStockTab;
