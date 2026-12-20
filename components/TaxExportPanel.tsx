// Phase 5 — "For your accountant". Pick a month (the monthly hand-over) or the
// whole year (the June filing pack) and download it as Excel, PDF or CSV.
// The files are made on this computer; nothing is uploaded.

import React, { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText, AlertTriangle, Lock } from 'lucide-react';
import { TaxExpense, TaxOrder, TaxSettings, nairobiDate } from '../utils/taxEngine';
import { HealthFlag, TaxDocument } from '../utils/taxHealth';
import { buildExportPack, monthsWithRecords, periodLabel } from '../utils/taxExport';
import { downloadCsv, downloadExcel, downloadPdf } from '../utils/taxExportFiles';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ksh = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;

interface Props {
  orders: TaxOrder[];
  expenses: TaxExpense[];
  docs: TaxDocument[];
  health: HealthFlag[];
  settings: TaxSettings;
  year: number;
  demo?: boolean;
}

const TaxExportPanel: React.FC<Props> = ({ orders, expenses, docs, health, settings, year, demo }) => {
  const months = useMemo(() => monthsWithRecords(orders, expenses, year), [orders, expenses, year]);
  /** 0 = whole year. Defaults to the last month that has anything in it. */
  const [month, setMonth] = useState<number>(() => months[0] || 0);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const pack = useMemo(() => buildExportPack({
    orders, expenses, docs, health, settings, demo,
    period: { year, month: month || null }, today: nairobiDate(new Date().toISOString()),
  }), [orders, expenses, docs, health, settings, year, month, demo]);
  const t = pack.totals;

  const run = async (what: string, fn: () => void | Promise<void>) => {
    setErr(null); setBusy(what);
    try { await fn(); } catch (e) { setErr(`Couldn't make the file: ${(e as Error)?.message || e}`); }
    finally { setBusy(null); }
  };

  const btn = (what: string, icon: React.ReactNode, text: string, fn: () => void | Promise<void>, primary = false) => (
    <button type="button" disabled={!!busy} onClick={() => run(what, fn)}
      className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all disabled:opacity-50 ${primary
        ? 'bg-[#3D8593] text-white hover:bg-[#0f1a1c]'
        : 'bg-white border border-neutral-200 text-gray-600 hover:border-[#3D8593] hover:text-[#3D8593]'}`}>
      {icon}{busy === what ? 'Making…' : text}
    </button>
  );

  return (
    <div className="bg-white rounded-2xl border border-neutral-100 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">For your accountant</p>
          <p className="text-[13px] font-bold text-gray-900 mt-1">
            {month ? 'Monthly report' : `Year-end pack for the June ${year + 1} filing`}
          </p>
          <p className="text-[11px] text-gray-500 mt-0.5 leading-snug max-w-xl">
            Income list, expense list and eTIMS list, with a summary, what was left out and why,
            what still needs fixing, and the questions to ask.
          </p>
        </div>
        <select value={month} onChange={e => setMonth(Number(e.target.value))}
          className="bg-neutral-50 border border-neutral-200 rounded-xl px-3 py-2 text-[12px] font-bold text-gray-800 outline-none focus:border-[#3D8593]">
          <option value={0}>Whole year {year}</option>
          {Array.from({ length: 12 }, (_, i) => 12 - i).map(m => (
            <option key={m} value={m}>{MONTHS[m - 1]} {year}{months.includes(m) ? '' : ' — nothing recorded'}</option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[
          { k: 'Sales counted', v: String(t.orders) },
          { k: 'Turnover', v: ksh(t.turnover) },
          { k: 'Profit (provable costs)', v: ksh(t.profitVerified) },
          { k: 'eTIMS issued / missing', v: `${t.etimsIssued} / ${t.etimsMissing}` },
        ].map(b => (
          <div key={b.k} className="rounded-xl bg-neutral-50/70 border border-neutral-100 px-3 py-2">
            <div className="text-[8px] font-black uppercase tracking-widest text-gray-400">{b.k}</div>
            <div className="text-[13px] font-black text-gray-900 mt-0.5">{b.v}</div>
          </div>
        ))}
      </div>

      {(t.toCheck > 0 || t.etimsProblems > 0) && (
        <p className="flex gap-2 text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2 leading-snug">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500" />
          <span>
            {periodLabel({ year, month: month || null })} still has {t.toCheck} problem{t.toCheck === 1 ? '' : 's'} to fix
            {t.etimsProblems ? ` and ${t.etimsProblems} eTIMS invoice${t.etimsProblems === 1 ? '' : 's'} that don't look right` : ''}.
            You can send it as it is — they're listed on a "Still to fix" page — or fix them first in Records health above.
          </span>
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {btn('xlsx', <FileSpreadsheet className="w-4 h-4" />, 'Excel — everything', () => downloadExcel(pack), true)}
        {btn('pdf', <FileText className="w-4 h-4" />, 'PDF to print', async () => { await downloadPdf(pack); })}
        {btn('inc', <Download className="w-3.5 h-3.5" />, 'Income CSV', () => downloadCsv(pack.income, `${pack.fileStem}-income.csv`))}
        {btn('exp', <Download className="w-3.5 h-3.5" />, 'Expenses CSV', () => downloadCsv(pack.expenses, `${pack.fileStem}-expenses.csv`))}
        {btn('etims', <Download className="w-3.5 h-3.5" />, 'eTIMS CSV', () => downloadCsv(pack.etims, `${pack.fileStem}-etims.csv`))}
      </div>
      {err && <p className="text-[11px] font-semibold text-rose-600">{err}</p>}

      <p className="flex gap-2 text-[10px] text-gray-400 leading-snug">
        <Lock className="w-3.5 h-3.5 shrink-0" />
        <span>
          Made on this computer and saved to your Downloads — nothing is uploaded. The files hold client names and
          your KRA PIN, so send them only to your accountant. Personal spending is never listed, only its total.
          {demo ? ' Demo page: the files are stamped DEMO and hold made-up figures.' : ''} Estimates only — not tax advice.
        </span>
      </p>
    </div>
  );
};

export default TaxExportPanel;
