// The "Tax check" box on the New Order form.
//
// Every order already lands in Admin → Tax by itself. This box is there so it
// lands SORTED: it shows what the order will count as, what Dennis earns on it
// and what the eTIMS invoice should be for, and lists what is still missing
// while the form is open — instead of a backlog to fill in at year end.

import React from 'react';
import { AlertTriangle, CheckCircle2, Info, Receipt } from 'lucide-react';
import { OrderTaxCheck, OrderTaxChoice, TYPE_HELP } from '../utils/orderTaxCheck';
import { TaxOrderType } from '../utils/taxEngine';

const TYPES: { id: TaxOrderType; label: string }[] = [
  { id: 'AGENT', label: 'Agent (my fee)' },
  { id: 'STOCK', label: 'My stock' },
  { id: 'SHIPPING_ONLY', label: 'Shipping only' },
];

const ksh = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;

interface Props {
  check: OrderTaxCheck;
  choice: OrderTaxChoice;
  onChoice: (c: OrderTaxChoice) => void;
  inputCls: string;
}

const NewOrderTaxCheck: React.FC<Props> = ({ check, choice, onChoice, inputCls }) => {
  const { order, figures, todo, isSale, guessedType } = check;
  const shownType = choice.type || guessedType;
  const must = todo.filter(t => t.level === 'must');
  const rest = todo.filter(t => t.level !== 'must');
  const allGood = todo.length === 0;

  return (
    <div className={`rounded-2xl border p-4 space-y-3 ${must.length ? 'border-amber-300 bg-amber-50/50' : allGood ? 'border-emerald-200 bg-emerald-50/40' : 'border-neutral-200 bg-neutral-50/60'}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-gray-500">
          <Receipt className="w-3.5 h-3.5 text-[#3D8593]" /> Tax check
        </span>
        <span className={`text-[10px] font-black uppercase tracking-widest ${must.length ? 'text-amber-700' : allGood ? 'text-emerald-700' : 'text-gray-400'}`}>
          {must.length ? `${must.length} to fix` : allGood ? 'All sorted' : `${rest.length} to do`}
        </span>
      </div>

      {/* What kind of deal. Left untapped it stays as the dashboard guesses it. */}
      <div>
        <div className="flex gap-1.5">
          {TYPES.map(t => (
            <button key={t.id} type="button"
              onClick={() => onChoice({ ...choice, type: choice.type === t.id ? null : t.id })}
              className={`flex-1 py-2 rounded-xl border text-[9px] font-black uppercase tracking-wider transition-all ${shownType === t.id
                ? choice.type ? 'bg-[#3D8593] border-[#3D8593] text-white' : 'bg-white border-[#3D8593] text-[#3D8593]'
                : 'bg-white border-neutral-200 text-gray-400 hover:border-[#3D8593]'}`}>
              {t.label}
            </button>
          ))}
        </div>
        <p className="text-[10px] font-semibold text-gray-500 mt-1.5 leading-snug">
          {choice.type ? '' : 'Guessed — tap to confirm. '}{TYPE_HELP[shownType]}
        </p>
      </div>

      {shownType === 'SHIPPING_ONLY' && (
        <div>
          <label className="text-[9px] font-black uppercase tracking-widest text-gray-400 block mb-1">What your shipping agent charges you (KES)</label>
          <input type="text" inputMode="numeric" value={choice.agentChargeKsh || ''}
            onChange={e => onChoice({ ...choice, agentChargeKsh: e.target.value })}
            className={inputCls + ' py-2 bg-white'} placeholder="e.g. 12500" />
        </div>
      )}

      {/* The three numbers that matter for tax. */}
      <div className="grid grid-cols-3 gap-2 text-center">
        {[
          { label: 'You keep', value: figures.costMissing ? '? — add cost' : ksh(figures.profit) },
          { label: 'Counts as turnover', value: ksh(figures.turnover) },
          { label: 'eTIMS invoice for', value: ksh(figures.etimsShouldCover) },
        ].map(b => (
          <div key={b.label} className="bg-white rounded-xl border border-neutral-100 px-2 py-2">
            <div className="text-[8px] font-black uppercase tracking-widest text-gray-400">{b.label}</div>
            <div className="text-xs font-black text-gray-900 mt-0.5">{b.value}</div>
          </div>
        ))}
      </div>
      {!isSale && (
        <p className="text-[10px] font-semibold text-gray-500 flex gap-1.5 leading-snug">
          <Info className="w-3.5 h-3.5 shrink-0 text-gray-400" />
          Not paid yet, so it doesn't count toward tax until money comes in.
        </p>
      )}

      {todo.length > 0 && (
        <ul className="space-y-1.5">
          {todo.map(t => (
            <li key={t.id} className={`flex gap-1.5 text-[11px] font-semibold leading-snug ${t.level === 'must' ? 'text-amber-800' : 'text-gray-600'}`}>
              {t.level === 'must'
                ? <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px text-amber-500" />
                : <span className="w-3.5 shrink-0 text-center text-gray-300">•</span>}
              <span>{t.text}</span>
            </li>
          ))}
        </ul>
      )}
      {allGood && (
        <p className="flex gap-1.5 text-[11px] font-semibold text-emerald-700">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-px" /> Nothing left to fill in for tax on this order.
        </p>
      )}

      {isSale && figures.etimsShouldCover > 0 && (
        <div>
          <label className="text-[9px] font-black uppercase tracking-widest text-gray-400 block mb-1">eTIMS invoice number <span className="normal-case font-medium text-gray-300">— if you've issued it</span></label>
          <input type="text" value={choice.etimsInvoiceNo || ''}
            onChange={e => onChoice({ ...choice, etimsInvoiceNo: e.target.value })}
            className={inputCls + ' py-2 bg-white'} placeholder="e.g. KRACU0100012345" />
        </div>
      )}
      <p className="text-[9px] font-semibold text-gray-400">
        {order.type === 'AGENT' && !order.ownProduct ? 'Only your fee is your income; the goods money passes through. ' : ''}
        Estimates only — not tax advice.
      </p>
    </div>
  );
};

export default NewOrderTaxCheck;
