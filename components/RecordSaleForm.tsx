import React, { useEffect, useMemo, useState } from 'react';
import { Check, AlertTriangle, X } from 'lucide-react';
import { Product } from '../types';
import { updateProduct, recordShopSale } from '../services/supabaseData';
import { priceForSelection } from '../utils/productPricing';
import { deductionPatch, saleLabel } from '../utils/stockDeduction';

/**
 * "I just sold one of these."
 *
 * The WhatsApp path only catches sales that began with a tap on the website.
 * Most do not: somebody walks up, likes a pegboard and pays for it. Those
 * still have to come off the shelf and still have to be counted, and until
 * now there was nowhere to say so — the stock stayed on sale and the money
 * stayed invisible.
 *
 * Same two effects as answering an enquiry, from the same shared rules: the
 * pieces come off the product and the chosen options, and a paid invoice is
 * written so the money reaches Reports.
 */

const money = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;

interface Props {
  products: Product[];
  /** Reload stock and invoices once a sale lands. */
  onRecorded: () => void;
  onClose: () => void;
}

const RecordSaleForm: React.FC<Props> = ({ products, onRecorded, onClose }) => {
  const [productId, setProductId] = useState('');
  /** Chosen option per group, as a position in the product's own list. */
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [qty, setQty] = useState('1');
  const [amount, setAmount] = useState('');
  const [amountTouched, setAmountTouched] = useState(false);
  const [cost, setCost] = useState('');
  const [buyer, setBuyer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const sorted = useMemo(
    () => [...products].sort((a, b) => a.name.localeCompare(b.name)), [products]);
  const product = useMemo(
    () => sorted.find(p => p.id === productId), [sorted, productId]);

  /** The option groups, in the order the catalogue lists them. */
  const groups = useMemo(() => {
    if (!product) return [] as { type: string; options: { index: number; label: string; stock?: number }[] }[];
    const order: string[] = [];
    const byType = new Map<string, { index: number; label: string; stock?: number }[]>();
    (product.variations || []).forEach((v, index) => {
      const type = (v.type || 'Option').trim();
      if (!byType.has(type)) { byType.set(type, []); order.push(type); }
      byType.get(type)!.push({ index, label: (v.name || '').trim(), stock: v.stockCount });
    });
    return order.map(type => ({ type, options: byType.get(type)! }));
  }, [product]);

  const chosen = useMemo(() => (Object.values(picked) as number[]).sort((a, b) => a - b), [picked]);
  const n = Math.max(1, parseInt(qty || '1', 10) || 1);

  // Start from what the shop would have charged, and stop the moment he types
  // his own figure — a walk-in price is often not the shelf price.
  const suggested = useMemo(() => {
    if (!product) return 0;
    const selected = chosen.map(i => (product.variations || [])[i]).filter(Boolean);
    return Math.round(priceForSelection(product, selected) * n);
  }, [product, chosen, n]);

  useEffect(() => {
    if (!amountTouched) setAmount(suggested > 0 ? String(suggested) : '');
  }, [suggested, amountTouched]);

  const reset = () => {
    setProductId(''); setPicked({}); setQty('1');
    setAmount(''); setAmountTouched(false); setCost(''); setBuyer('');
  };

  const shortOfStock = chosen.some(i => {
    const s = (product?.variations || [])[i]?.stockCount;
    return typeof s === 'number' && s < n;
  });

  const submit = async () => {
    if (!product) { setError('Choose what you sold.'); return; }
    const received = Math.round(Number(amount) || 0);
    if (received <= 0) { setError('Type the amount you received.'); return; }
    const spent = cost.trim() === '' ? undefined : Math.round(Number(cost) || 0);

    setBusy(true); setError(null); setDone(null);

    // Stock first: if the invoice fails afterwards he is told, and the money
    // can be added from Sold Stock. If stock failed and we invoiced anyway,
    // the shop would keep selling something that has gone.
    const stock = await updateProduct(product.id, deductionPatch(product, chosen, n));
    if (!stock.success) {
      setBusy(false);
      setError('Stock could not be updated, so nothing was recorded. Try again.');
      return;
    }

    const res = await recordShopSale({
      clientName: buyer,
      productName: saleLabel(product, chosen),
      quantity: n,
      receivedKES: received,
      costKES: spent,
    });
    setBusy(false);

    if (!res.success || !res.invoiceNumber) {
      setError(res.error || 'The stock came off, but the money was not recorded. Add it from this tab.');
      onRecorded();
      return;
    }

    setDone(`${money(received)} recorded as ${res.invoiceNumber}. ${n} piece${n === 1 ? '' : 's'} off the shelf.`);
    reset();
    onRecorded();
  };

  const field = 'w-full px-3 py-2.5 rounded-xl border border-neutral-200 text-sm font-bold text-gray-900 focus:outline-none focus:border-[#3D8593] bg-white';
  const lbl = 'text-[9px] font-black uppercase tracking-widest text-gray-400 mb-1 block';

  return (
    <div className="bg-white rounded-2xl border border-neutral-100 overflow-hidden">
      <div className="px-6 py-4 border-b border-neutral-50 flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-black text-gray-900 tracking-tight">Record a sale</h3>
          <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-0.5">
            Sold in person — takes the stock off and counts the money
          </p>
        </div>
        <button onClick={onClose} className="p-2 rounded-lg text-gray-300 hover:text-gray-600 transition-colors" title="Close">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-6 space-y-4">
        {error && (
          <div className="flex items-start gap-3 bg-rose-50 border border-rose-100 rounded-xl p-4">
            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
            <p className="text-sm font-medium text-rose-900">{error}</p>
          </div>
        )}
        {done && (
          <div className="flex items-start gap-3 bg-emerald-50 border border-emerald-100 rounded-xl p-4">
            <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <p className="text-sm font-medium text-emerald-900">{done}</p>
          </div>
        )}

        <div>
          <label className={lbl}>What did you sell</label>
          <select
            className={field}
            value={productId}
            onChange={e => { setProductId(e.target.value); setPicked({}); setAmountTouched(false); setDone(null); }}
          >
            <option value="">Choose an item…</option>
            {sorted.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}{typeof p.stockCount === 'number' ? ` — ${p.stockCount} in stock` : ''}
              </option>
            ))}
          </select>
        </div>

        {groups.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {groups.map(g => (
              <div key={g.type}>
                <label className={lbl}>{g.type}</label>
                <select
                  className={field}
                  value={picked[g.type] ?? ''}
                  onChange={e => {
                    const v = e.target.value;
                    setPicked(prev => {
                      const next = { ...prev };
                      if (v === '') delete next[g.type]; else next[g.type] = Number(v);
                      return next;
                    });
                    setAmountTouched(false);
                  }}
                >
                  <option value="">— none —</option>
                  {g.options.map(o => (
                    <option key={o.index} value={o.index}>
                      {o.label}{typeof o.stock === 'number' ? ` (${o.stock} left)` : ''}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className={lbl}>How many</label>
            <input className={field} inputMode="numeric" value={qty}
              onChange={e => { setQty(e.target.value.replace(/[^0-9]/g, '')); setAmountTouched(false); }} />
          </div>
          <div>
            <label className={lbl}>Amount received</label>
            <input className={field} inputMode="numeric" value={amount} placeholder="KES"
              onChange={e => { setAmount(e.target.value.replace(/[^0-9]/g, '')); setAmountTouched(true); }} />
          </div>
          <div>
            <label className={lbl}>What it cost you <span className="text-neutral-300 font-bold normal-case tracking-normal">— optional</span></label>
            <input className={field} inputMode="numeric" value={cost} placeholder="KES"
              onChange={e => setCost(e.target.value.replace(/[^0-9]/g, ''))} />
          </div>
          <div>
            <label className={lbl}>Who bought it</label>
            <input className={field} value={buyer} placeholder="Name or phone"
              onChange={e => setBuyer(e.target.value)} />
          </div>
        </div>

        {shortOfStock && (
          <div className="flex items-start gap-3 bg-amber-50 border border-amber-100 rounded-xl p-4">
            <AlertTriangle className="w-4 h-4 text-[#FF9900] shrink-0 mt-0.5" />
            <p className="text-[12px] font-medium text-amber-900/80 leading-relaxed">
              That is more than the count says you have. Recording it anyway is fine — the count was
              probably already behind — it just will not go below zero.
            </p>
          </div>
        )}

        <p className="text-[11px] font-medium text-gray-400 leading-relaxed">
          {product
            ? <>Recording <strong className="text-gray-600">{saleLabel(product, chosen)}</strong>{n > 1 ? ` × ${n}` : ''}.{' '}
              {suggested > 0 && !amountTouched && <>The shop price is {money(suggested)} — change it if you sold it for something else. </>}
              {cost
                ? <span className="text-emerald-600 font-bold">You kept {money(Math.max(0, (Number(amount) || 0) - (Number(cost) || 0)))}.</span>
                : 'Add what it cost you and your earnings are counted too.'}</>
            : 'Pick the item and its options, and the shop price fills itself in.'}
        </p>

        <div className="flex items-center gap-2 pt-1">
          <button onClick={submit} disabled={busy || !product}
            className="px-5 py-2.5 rounded-xl bg-emerald-500 text-white text-[10px] font-black uppercase tracking-widest hover:bg-emerald-600 transition-colors disabled:opacity-40">
            {busy ? 'Recording…' : `Record sale — take ${n} off`}
          </button>
          <button onClick={onClose} disabled={busy}
            className="px-4 py-2.5 rounded-xl border border-neutral-200 text-gray-500 text-[10px] font-black uppercase tracking-widest hover:bg-neutral-50 transition-colors disabled:opacity-40">
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

export default RecordSaleForm;
