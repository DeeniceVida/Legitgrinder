import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Clock, ShieldAlert } from 'lucide-react';
import { headlineCount, HealthFlag, HealthRef, HealthSeverity } from '../utils/taxHealth';

/**
 * Records health — the "don't get bitten" panel. One line per way a return
 * can be questioned, with a count, why it matters, and the exact orders or
 * expenses to open and fix. The checks themselves are in utils/taxHealth.ts.
 *
 * Critical (changes the tax figures) and important (weakens a cost claim)
 * show by default and make up the headline count. Nice-to-haves sit behind a
 * toggle and never count.
 */
const SHOW = 25;

const GROUP: Record<HealthSeverity, { title: string; note: string }> = {
  critical: { title: 'Critical', note: 'changes your tax figures' },
  important: { title: 'Important', note: 'weakens a cost claim' },
  optional: { title: 'Nice to have', note: 'extra backing — never counted as missing' },
};

const TaxHealthPanel: React.FC<{
  flags: HealthFlag[];
  year: number;
  onOpen: (ref: HealthRef) => void;
  /** The headline before the last import, to show what it changed. */
  before?: number | null;
}> = ({ flags, year, onOpen, before }) => {
  const [open, setOpen] = useState<string | null>(null);
  const [more, setMore] = useState<Record<string, number>>({});
  const [showOptional, setShowOptional] = useState(false);
  const counted = flags.filter(f => !f.pending && f.severity !== 'optional');
  const problems = headlineCount(flags);
  const critical = counted.filter(f => f.severity === 'critical').reduce((t, f) => t + f.items.length, 0);
  const clear = counted.filter(f => f.items.length === 0).length;
  const optional = flags.filter(f => f.severity === 'optional');
  const optionalCount = optional.reduce((t, f) => t + f.items.length, 0);

  const row = (f: HealthFlag) => {
    const n = f.items.length;
    const isOpen = open === f.id;
    const shown = more[f.id] || SHOW;
    const bad = f.severity === 'critical';
    const soft = f.severity === 'optional';
    const icon = f.pending ? <Clock className="w-4 h-4 text-gray-300" />
      : n === 0 ? <CheckCircle2 className="w-4 h-4 text-emerald-500" />
      : <AlertTriangle className={`w-4 h-4 ${bad ? 'text-red-500' : soft ? 'text-gray-400' : 'text-[#FF9900]'}`} />;
    const badge = f.pending ? 'bg-neutral-100 text-gray-400'
      : n === 0 ? 'bg-emerald-50 text-emerald-600'
      : bad ? 'bg-red-50 text-red-600' : soft ? 'bg-neutral-100 text-gray-500' : 'bg-amber-50 text-[#c77700]';
    return (
      <li key={f.id} className="py-3">
        <button
          disabled={!!f.pending || n === 0}
          onClick={() => setOpen(isOpen ? null : f.id)}
          className="w-full flex items-start gap-3 text-left disabled:cursor-default"
        >
          <span className="mt-0.5">{icon}</span>
          <span className="flex-1 min-w-0">
            <span className={`block text-[13px] font-black ${f.pending ? 'text-gray-400' : 'text-gray-800'}`}>{f.title}</span>
            <span className="block text-[11px] text-gray-500 mt-0.5 leading-snug">{f.pending || f.why}</span>
          </span>
          <span className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-black ${badge}`}>{f.pending ? 'later' : n}</span>
          {!f.pending && n > 0 && <ChevronDown className={`w-4 h-4 text-gray-400 mt-1 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} />}
        </button>
        {isOpen && (
          <ul className="mt-3 ml-7 space-y-1">
            {f.items.slice(0, shown).map((it, i) => (
              <li key={i} className="flex items-center gap-3 rounded-xl bg-neutral-50 px-3 py-2">
                <span className="flex-1 min-w-0">
                  <span className="block text-[12px] font-bold text-gray-800 truncate">{it.label}</span>
                  <span className="block text-[10px] text-gray-500 truncate">{it.detail}</span>
                </span>
                <button onClick={() => onOpen(it.ref)}
                  className="shrink-0 text-[11px] font-black text-[#3D8593] px-2.5 py-1 rounded-lg hover:bg-white">Open</button>
              </li>
            ))}
            {n > shown && (
              <li>
                <button onClick={() => setMore(m => ({ ...m, [f.id]: shown + SHOW }))}
                  className="w-full py-2 rounded-xl text-[11px] font-black text-gray-500 hover:bg-neutral-50">
                  Show more ({n - shown} left)
                </button>
              </li>
            )}
          </ul>
        )}
      </li>
    );
  };

  const group = (sev: HealthSeverity) => {
    const list = flags.filter(f => f.severity === sev);
    if (!list.length) return null;
    return (
      <div key={sev} className="mt-4">
        <p className="text-[10px] font-black uppercase tracking-wider text-gray-400">
          {GROUP[sev].title} <span className="normal-case font-bold tracking-normal">— {GROUP[sev].note}</span>
        </p>
        <ul className="divide-y divide-neutral-100">{list.map(row)}</ul>
      </div>
    );
  };

  return (
    <div className="bg-white rounded-2xl border border-neutral-100 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-[#3D8593]" />
          <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Records health {year}</p>
        </div>
        <p className="text-[11px] font-bold text-gray-500">
          {problems === 0 ? 'Nothing to fix.' : `${problems} thing${problems === 1 ? '' : 's'} to fix`}
          {critical > 0 && <span className="text-red-600"> ({critical} critical)</span>}
          {' '}· {clear} of {counted.filter(f => !f.pending).length} checks clear
        </p>
      </div>
      {before != null && before !== problems && (
        <p className="mt-2 text-[12px] font-bold text-emerald-700 bg-emerald-50 rounded-xl px-3 py-2">
          Your last import took this from {before} to {problems}.
        </p>
      )}
      <p className="text-[11px] text-gray-500 mt-1">
        KRA checks returns against eTIMS sales and the money in your Till and bank. Fix these before 30 June so nothing bites at filing time.
      </p>

      {group('critical')}
      {group('important')}

      {optional.length > 0 && (
        <div className="mt-4">
          <button onClick={() => setShowOptional(s => !s)}
            className="text-[11px] font-black text-gray-500 hover:text-gray-700 flex items-center gap-1">
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showOptional ? 'rotate-180' : ''}`} />
            {showOptional ? 'Hide' : 'Show'} nice-to-haves ({optionalCount})
          </button>
          {showOptional && group('optional')}
        </div>
      )}
    </div>
  );
};

export default TaxHealthPanel;
