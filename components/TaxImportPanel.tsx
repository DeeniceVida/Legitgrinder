import React, { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { ChevronDown, FileSpreadsheet, Undo2, Upload } from 'lucide-react';
import { MoneyChannel, TaxOrder, TaxOrderType, TaxSettings } from '../utils/taxEngine';
import {
  Grid, Mapping, StatementField, SheetField, STATEMENT_FIELDS, SHEET_FIELDS, findHeaderRow,
  guessStatementMapping, guessSheetMapping, rowsToTransactions, rowsToSheetOrders, matchPayment, TaxTransaction, SheetRowPreview,
} from '../utils/taxImport';
import type { TaxImport } from '../services/tax';
import type { TaxStore } from './TaxTab';

/**
 * Admin → Tax → Import. Four steps: what it is, the file, which column is
 * which, and a preview. Nothing is saved before the last button. The file is
 * read in this browser; the original is kept in private storage.
 *
 * Importing the same statement twice is harmless — lines already there are
 * skipped. Any import can be undone, which removes everything it added.
 */

type Kind = 'sheet' | 'statement';
const CHANNELS: { id: MoneyChannel; label: string }[] = [
  { id: 'till', label: 'Till (M-Pesa business)' },
  { id: 'mpesa_personal', label: 'Personal M-Pesa' },
  { id: 'bank_kes', label: 'I&M bank — KES account' },
  { id: 'bank_usd', label: 'I&M bank — USD Sapphire' },
  { id: 'card', label: 'Card' },
];
const TYPE_LABEL: Record<TaxOrderType, string> = { AGENT: 'Agent orders', STOCK: 'Stock sales', SHIPPING_ONLY: 'Shipping only' };
const money = (n: number) => Math.round(n).toLocaleString('en-US');
const cellText = (v: unknown) => (v == null ? '' : String(v));

const readGrid = async (file: File): Promise<{ sheets: string[]; grids: Record<string, Grid> }> => {
  const isText = /\.(csv|txt)$/i.test(file.name) || /csv|text\/plain/.test(file.type);
  // raw:true on CSV keeps "03/04/2026" as written, instead of the library
  // deciding it's 4 March US-style. Dates are read by parseDate, day first.
  const wb = isText
    ? XLSX.read(await file.text(), { type: 'string', raw: true })
    : XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const grids: Record<string, Grid> = {};
  for (const name of wb.SheetNames) {
    grids[name] = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' }) as Grid;
  }
  return { sheets: wb.SheetNames, grids };
};

const TaxImportPanel: React.FC<{
  orders: TaxOrder[];
  settings: TaxSettings;
  imports: TaxImport[];
  ready: boolean;
  store: TaxStore;
  /** Reload what an import (or undoing one) changed. */
  onChanged: () => Promise<void> | void;
}> = ({ orders, settings, imports, ready, store, onChanged }) => {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>('statement');
  const [channel, setChannel] = useState<MoneyChannel>('till');
  const [usd, setUsd] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [sheets, setSheets] = useState<string[]>([]);
  const [grids, setGrids] = useState<Record<string, Grid>>({});
  const [sheet, setSheet] = useState('');
  const [headerRow, setHeaderRow] = useState(0);
  const [stMap, setStMap] = useState<Mapping<StatementField>>({});
  const [shMap, setShMap] = useState<Mapping<SheetField>>({});
  const [defaultType, setDefaultType] = useState<TaxOrderType>('AGENT');
  const [include, setInclude] = useState<Record<number, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const [showSkipped, setShowSkipped] = useState(false);
  // Bumped on reset so the file box empties and the same file can be picked again.
  const [fileKey, setFileKey] = useState(0);

  const grid = grids[sheet] || [];
  const header = grid[headerRow] || [];
  const fx = kind === 'statement' && usd ? settings.usdKshRate : 1;

  const setUp = (g: Grid, k: Kind) => {
    const h = findHeaderRow(g, k);
    setHeaderRow(h);
    if (k === 'statement') setStMap(guessStatementMapping(g[h] || []));
    else setShMap(guessSheetMapping(g[h] || []));
    setInclude({});
  };

  const pick = async (f: File | null) => {
    setErr(''); setDone(''); setFile(f);
    if (!f) return;
    try {
      const r = await readGrid(f);
      setSheets(r.sheets); setGrids(r.grids); setSheet(r.sheets[0]);
      setUp(r.grids[r.sheets[0]] || [], kind);
    } catch (e: any) { setErr(`Couldn't read that file: ${e.message || e}. Save it as CSV or Excel (.xlsx) and try again.`); }
  };

  const statement = useMemo(() => {
    if (kind !== 'statement' || !grid.length) return null;
    const r = rowsToTransactions(grid, headerRow, stMap, channel, fx);
    // Money in with the M-Pesa code already on an invoice: tagged and linked now.
    const txns = r.txns.map(t => {
      const m = matchPayment(t, orders, settings);
      return m?.method === 'reference' ? { ...t, tag: 'business_income' as const, orderKey: m.orderKey, matchMethod: 'reference' as const } : t;
    });
    return { txns, skipped: r.skipped };
  }, [kind, grid, headerRow, stMap, channel, fx, orders, settings]);

  const sheetPreview = useMemo(() => {
    if (kind !== 'sheet' || !grid.length) return null;
    return rowsToSheetOrders(grid, headerRow, shMap, defaultType, orders, file?.name || 'sheet');
  }, [kind, grid, headerRow, shMap, defaultType, orders, file]);

  // New orders and sure / fairly sure fills go in; complete duplicates and unsure fills wait for a tick.
  const included = (r: SheetRowPreview) => include[r.row] ?? (r.fill ? r.fill.confidence !== 'low' : !r.duplicateOf);

  const reset = () => { setFileKey(k => k + 1); setFile(null); setSheets([]); setGrids({}); setSheet(''); setInclude({}); setShowSkipped(false); };

  const doImport = async () => {
    if (!file) return;
    setBusy(true); setErr(''); setDone('');
    try {
      const imp = await store.createImport(kind === 'sheet' ? 'invoice_sheet' : 'statement', kind === 'statement' ? channel : null, file);
      if (kind === 'statement' && statement) {
        const saved = await store.insertTxns(imp.id, statement.txns);
        const already = statement.txns.length - saved.length;
        const matched = saved.filter(t => t.matchMethod === 'reference').length;
        setDone(`Imported ${saved.length} line${saved.length === 1 ? '' : 's'}`
          + (already ? `; ${already} already there were skipped` : '')
          + (matched ? `; ${matched} matched to orders by M-Pesa code` : '') + '. Tag the rest below.');
      } else if (sheetPreview) {
        const picked = sheetPreview.rows.filter(included);
        const rows = picked.filter(r => !r.fill && !r.duplicateOf).map(r => r.order);
        const fills = picked.filter(r => r.fill).map(r => r.fill!);
        const saved = rows.length ? await store.insertSheetOrders(imp.id, rows) : [];
        const filled = fills.length ? await store.fillInvoices(imp.id, fills) : [];
        const missing = picked.filter(r => !r.fill && !r.duplicateOf && r.costMissing).length;
        setDone([
          filled.length ? `Filled in ${filled.length} dashboard invoice${filled.length === 1 ? '' : 's'}` : '',
          saved.length ? `added ${saved.length} order${saved.length === 1 ? '' : 's'} not in the dashboard` : '',
          rows.length - saved.length ? `${rows.length - saved.length} imported before were skipped` : '',
          missing ? `${missing} with no cost recorded — listed in Records health` : '',
        ].filter(Boolean).join('; ').replace(/^./, c => c.toUpperCase()) + '.');
      }
      reset();
      await onChanged();
    } catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const undo = async (imp: TaxImport) => {
    if (!window.confirm(`Undo the import of ${imp.fileName || 'this file'}? Everything it added (${imp.rowCount} rows, and any tags or expenses made from them) is removed.`)) return;
    setBusy(true); setErr('');
    try { await store.deleteImport(imp); await onChanged(); setDone('Import undone.'); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const sel = 'px-3 py-2 rounded-xl bg-neutral-50 border border-neutral-200 text-[12px] font-bold text-gray-800';
  const lab = 'text-[10px] font-black uppercase tracking-wider text-gray-400';
  const choice = (active: boolean) => `px-4 py-3 rounded-2xl border-2 text-left transition-colors ${active ? 'border-[#3D8593] bg-teal-50/40' : 'border-neutral-100 hover:border-neutral-200'}`;

  const columnSelect = (value: number | undefined, onChange: (v: number | undefined) => void) => (
    <select className={`${sel} w-full`} value={value ?? ''} onChange={e => onChange(e.target.value === '' ? undefined : Number(e.target.value))}>
      <option value="">— not in this file —</option>
      {header.map((h, i) => <option key={i} value={i}>{cellText(h) || `Column ${i + 1}`}</option>)}
    </select>
  );

  return (
    <div className="bg-white rounded-2xl border border-neutral-100">
      <button onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between p-5">
        <span className="flex items-center gap-2">
          <Upload className="w-4 h-4 text-[#3D8593]" />
          <span className="text-[9px] font-black uppercase tracking-widest text-gray-400">Import — invoice sheet, M-Pesa, Till or bank statement</span>
        </span>
        <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="px-5 pb-5 space-y-5">
          {!ready && (
            <p className="text-[12px] font-bold text-[#c77700]">Importing switches on once add_tax_imports.sql has been run in Supabase.</p>
          )}

          {/* 1 — what */}
          <div>
            <p className={lab}>1 · What are you importing?</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2">
              <button className={choice(kind === 'statement')} onClick={() => { setKind('statement'); reset(); }}>
                <span className="block text-[13px] font-black text-gray-800">A statement</span>
                <span className="block text-[11px] text-gray-500 mt-0.5">M-Pesa, Till or I&M bank — CSV or Excel. Each line is then tagged business, personal, owner's pay or client money.</span>
              </button>
              <button className={choice(kind === 'sheet')} onClick={() => { setKind('sheet'); reset(); }}>
                <span className="block text-[13px] font-black text-gray-800">My invoice sheet</span>
                <span className="block text-[11px] text-gray-500 mt-0.5">Your own Excel of 2026 invoices. Each row becomes an order; rows with no cost are flagged.</span>
              </button>
            </div>
            {kind === 'statement' && (
              <div className="flex flex-wrap items-center gap-3 mt-3">
                <select className={sel} value={channel} onChange={e => { const c = e.target.value as MoneyChannel; setChannel(c); setUsd(c === 'bank_usd'); }}>
                  {CHANNELS.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                </select>
                <label className="flex items-center gap-2 text-[12px] font-bold text-gray-700">
                  <input type="checkbox" checked={usd} onChange={e => setUsd(e.target.checked)} />
                  Amounts are in US dollars — convert at KES {settings.usdKshRate}
                </label>
              </div>
            )}
          </div>

          {/* 2 — file */}
          <div>
            <p className={lab}>2 · The file</p>
            <input key={fileKey} type="file" accept=".csv,.xlsx,.xls,.txt"
              onChange={e => pick(e.target.files?.[0] || null)}
              className="mt-2 text-[12px] text-gray-600 file:mr-3 file:px-4 file:py-2.5 file:rounded-xl file:border-0 file:bg-[#0f1a1c] file:text-white file:text-[11px] file:font-black" />
            <p className="text-[11px] text-gray-400 mt-1.5">
              CSV or Excel. A PDF statement needs converting first — the M-Pesa business portal and I&M online banking both offer an Excel/CSV download.
            </p>
            {sheets.length > 1 && (
              <select className={`${sel} mt-2`} value={sheet} onChange={e => { setSheet(e.target.value); setUp(grids[e.target.value] || [], kind); }}>
                {sheets.map(s => <option key={s} value={s}>Sheet: {s}</option>)}
              </select>
            )}
          </div>

          {/* 3 — columns */}
          {grid.length > 0 && (
            <div>
              <p className={lab}>3 · Which column is which? (guessed — check them)</p>
              <div className="flex items-center gap-2 mt-2 text-[12px] font-bold text-gray-600">
                Headings are on row
                <input type="number" min={1} max={grid.length} value={headerRow + 1}
                  onChange={e => { const h = Math.max(0, Math.min(grid.length - 1, Number(e.target.value) - 1)); setHeaderRow(h);
                    if (kind === 'statement') setStMap(guessStatementMapping(grid[h] || [])); else setShMap(guessSheetMapping(grid[h] || [])); }}
                  className={`${sel} w-20`} />
                <span className="text-gray-400 font-medium truncate">({header.map(cellText).filter(Boolean).join(' · ').slice(0, 120)})</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-3">
                {kind === 'statement'
                  ? STATEMENT_FIELDS.map(f => (
                    <label key={f.key} className="block">
                      <span className={lab}>{f.label}</span>
                      {columnSelect(stMap[f.key], v => setStMap(m => ({ ...m, [f.key]: v })))}
                      <span className="text-[10px] text-gray-400">{f.hint}</span>
                    </label>))
                  : SHEET_FIELDS.map(f => (
                    <label key={f.key} className="block">
                      <span className={lab}>{f.label}</span>
                      {columnSelect(shMap[f.key], v => setShMap(m => ({ ...m, [f.key]: v })))}
                      <span className="text-[10px] text-gray-400">{f.hint}</span>
                    </label>))}
                {kind === 'sheet' && (
                  <label className="block">
                    <span className={lab}>Rows are mostly</span>
                    <select className={`${sel} w-full`} value={defaultType} onChange={e => setDefaultType(e.target.value as TaxOrderType)}>
                      {(Object.keys(TYPE_LABEL) as TaxOrderType[]).map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
                    </select>
                    <span className="text-[10px] text-gray-400">Used where the sheet has no Type column</span>
                  </label>
                )}
              </div>
            </div>
          )}

          {/* 4 — preview */}
          {statement && (
            <div>
              <p className={lab}>4 · Preview</p>
              <p className="text-[12px] font-bold text-gray-700 mt-2">
                {statement.txns.length} line{statement.txns.length === 1 ? '' : 's'} to import
                {' '}— in KES {money(statement.txns.filter(t => t.direction === 'in').reduce((a, t) => a + t.amountKsh, 0))},
                {' '}out KES {money(statement.txns.filter(t => t.direction === 'out').reduce((a, t) => a + t.amountKsh, 0))}.
                {statement.txns.some(t => t.matchMethod === 'reference') && <> {statement.txns.filter(t => t.matchMethod === 'reference').length} match an invoice by M-Pesa code.</>}
                {statement.skipped.length > 0 && (
                  <button className="ml-2 text-[#3D8593] underline" onClick={() => setShowSkipped(s => !s)}>{statement.skipped.length} skipped</button>
                )}
              </p>
              {showSkipped && <SkippedList skipped={statement.skipped} />}
              <PreviewTable
                head={['Date', 'Details', 'Ref', 'In', 'Out', '']}
                rows={statement.txns.slice(0, 15).map(t => [t.date, t.description, t.reference || '',
                  t.direction === 'in' ? money(t.amountKsh) : '', t.direction === 'out' ? money(t.amountKsh) : '',
                  t.matchMethod === 'reference' ? 'matched' : ''])}
                more={statement.txns.length - 15}
              />
            </div>
          )}

          {sheetPreview && (
            <div>
              <p className={lab}>4 · Preview</p>
              <p className="text-[12px] font-bold text-gray-700 mt-2">
                {sheetPreview.rows.filter(included).length} of {sheetPreview.rows.length} invoices will be imported.
                {' '}{sheetPreview.rows.filter(r => r.costMissing).length} with no cost recorded.
                {' '}{sheetPreview.rows.filter(r => r.fill).length > 0 && <>{sheetPreview.rows.filter(r => r.fill).length} fill in figures or payment codes missing from dashboard invoices{sheetPreview.rows.some(r => r.fill?.confidence === 'low') && <> ({sheetPreview.rows.filter(r => r.fill?.confidence === 'low').length} unsure — tick the ones that are right)</>}.</>}
                {' '}{sheetPreview.rows.filter(r => r.duplicateOf).length > 0 && <>{sheetPreview.rows.filter(r => r.duplicateOf).length} already complete in the dashboard and left out.</>}
                {sheetPreview.skipped.length > 0 && (
                  <button className="ml-2 text-[#3D8593] underline" onClick={() => setShowSkipped(s => !s)}>{sheetPreview.skipped.length} skipped</button>
                )}
              </p>
              {showSkipped && <SkippedList skipped={sheetPreview.skipped} />}
              <div className="overflow-x-auto mt-2 max-h-80 overflow-y-auto border border-neutral-100 rounded-xl">
                <table className="w-full text-[11px]">
                  <thead className="sticky top-0 bg-neutral-50">
                    <tr className="text-left text-[9px] font-black uppercase tracking-widest text-gray-400">
                      <th className="p-2" /><th className="p-2">Date</th><th className="p-2">Client</th><th className="p-2">Item</th>
                      <th className="p-2">Type</th><th className="p-2 text-right">Received</th><th className="p-2">Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sheetPreview.rows.map(r => (
                      <tr key={r.row} className={`border-t border-neutral-100 ${included(r) ? '' : 'opacity-40'}`}>
                        <td className="p-2"><input type="checkbox" checked={included(r)} onChange={e => setInclude(m => ({ ...m, [r.row]: e.target.checked }))} /></td>
                        <td className="p-2 whitespace-nowrap">{r.order.date}</td>
                        <td className="p-2">{r.order.clientName}</td>
                        <td className="p-2 truncate max-w-[200px]">{r.order.description}</td>
                        <td className="p-2">{TYPE_LABEL[r.order.type as TaxOrderType]}</td>
                        <td className="p-2 text-right font-bold">{money(Number(r.order.receivedKsh ?? r.order.salePriceKsh ?? r.order.clientChargeKsh
                          ?? ((r.order.itemCostKsh || 0) + (r.order.serviceFeeKsh || 0))))}</td>
                        <td className="p-2 whitespace-nowrap">
                          {r.fill ? (
                            <span className={r.fill.confidence === 'low' ? 'text-[#c77700] font-bold' : 'text-[#3D8593] font-bold'}
                              title={r.fill.matchedOn}>
                              fills {r.fill.invoiceNumber}: {r.fill.fills.join(' + ')}
                              <span className="font-medium text-gray-400"> · {r.fill.confidence === 'high' ? 'sure' : r.fill.confidence === 'medium' ? 'fairly sure' : 'check'} ({r.fill.matchedOn})</span>
                            </span>
                          ) : r.duplicateOf ? <span className="text-gray-500">already complete in dashboard ({r.duplicateOf})</span>
                            : r.costMissing ? <span className="text-[#c77700] font-bold">no cost</span> : 'new order'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {(statement || sheetPreview) && (
            <div className="flex gap-2">
              <button disabled={!ready || busy || !((statement?.txns.length) || sheetPreview?.rows.some(included))} onClick={doImport}
                className="px-5 py-2.5 rounded-xl bg-[#3D8593] text-white text-[11px] font-black uppercase tracking-wider disabled:opacity-40">
                {busy ? 'Importing…' : 'Import'}
              </button>
              <button onClick={reset} className="px-5 py-2.5 rounded-xl bg-white border border-neutral-200 text-[11px] font-black uppercase tracking-wider text-gray-500">Cancel</button>
            </div>
          )}
          {err && <p className="text-[12px] font-bold text-red-600">{err}</p>}
          {done && <p className="text-[12px] font-bold text-emerald-600">{done}</p>}

          {imports.length > 0 && (
            <div>
              <p className={lab}>Imported so far</p>
              <ul className="mt-2 divide-y divide-neutral-100">
                {imports.map(imp => (
                  <li key={imp.id} className="py-2 flex items-center gap-3">
                    <FileSpreadsheet className="w-4 h-4 text-gray-300 shrink-0" />
                    <span className="flex-1 min-w-0">
                      <span className="block text-[12px] font-bold text-gray-800 truncate">{imp.fileName}</span>
                      <span className="block text-[10px] text-gray-400">
                        {imp.kind === 'invoice_sheet' ? 'Invoice sheet' : CHANNELS.find(c => c.id === imp.channel)?.label || 'Statement'}
                        {' · '}{imp.rowCount} rows · {new Date(imp.importedAt).toLocaleDateString('en-GB')}
                      </span>
                    </span>
                    <button disabled={busy} onClick={() => undo(imp)}
                      className="flex items-center gap-1 text-[11px] font-black text-red-500 px-2 py-1 rounded-lg hover:bg-red-50 disabled:opacity-40">
                      <Undo2 className="w-3.5 h-3.5" /> Undo
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const SkippedList: React.FC<{ skipped: { row: number; reason: string }[] }> = ({ skipped }) => (
  <ul className="mt-2 text-[11px] text-gray-500 max-h-32 overflow-y-auto bg-neutral-50 rounded-xl p-3">
    {skipped.slice(0, 200).map((s, i) => <li key={i}>Row {s.row}: {s.reason}</li>)}
  </ul>
);

const PreviewTable: React.FC<{ head: string[]; rows: string[][]; more: number }> = ({ head, rows, more }) => (
  <div className="overflow-x-auto mt-2 border border-neutral-100 rounded-xl">
    <table className="w-full text-[11px]">
      <thead className="bg-neutral-50"><tr className="text-left text-[9px] font-black uppercase tracking-widest text-gray-400">
        {head.map((h, i) => <th key={i} className="p-2">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => (
        <tr key={i} className="border-t border-neutral-100">{r.map((c, j) => (
          <td key={j} className={`p-2 ${j >= 3 && j <= 4 ? 'text-right font-bold' : ''} ${j === 1 ? 'truncate max-w-[260px]' : 'whitespace-nowrap'} ${c === 'matched' ? 'text-emerald-600 font-bold' : ''}`}>{c}</td>))}
        </tr>))}</tbody>
    </table>
    {more > 0 && <p className="text-[10px] text-gray-400 p-2">…and {more} more</p>}
  </div>
);

export default TaxImportPanel;
