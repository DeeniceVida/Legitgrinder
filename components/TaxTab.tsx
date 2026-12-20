import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, ChevronDown, Info, PiggyBank, Scale, TrendingUp } from 'lucide-react';
import { Invoice, Product } from '../types';
import {
  DEFAULT_TAX_SETTINGS, TaxSettings, TaxOrderRow, TaxExpense, buildOrders, summariseYear, ownerPin,
} from '../utils/taxEngine';
import { DEMO_DOCUMENTS, DEMO_EXPENSES, DEMO_ORDER_ROWS, DEMO_SHIPMENTS, DEMO_TRANSACTIONS, DEMO_UNCLEAR_ROWS } from '../utils/taxDemo';
import type { TaxShipment } from '../utils/taxShipments';
import { TaxTransaction, TxnTag, guessExpenseCategory } from '../utils/taxImport';
import { recordsHealth, headlineCount, paidOrderKeys, HealthRef, TaxDocument, DocumentKind } from '../utils/taxHealth';
import {
  TaxSetupNeeded, fetchTaxSettings, saveTaxSettings, fetchTaxOrderRows, saveTaxOrderRow, deleteTaxOrderRow,
  fetchTaxExpenses, saveTaxExpense, deleteTaxExpense,
  fetchTaxDocuments, addTaxDocument, openTaxDocument, deleteTaxDocument,
  TaxImport, fetchTaxImports, fetchTaxTransactions, createTaxImport, insertTaxTransactions, insertSheetOrders,
  deleteTaxImport, tagTaxTransaction, fillInvoiceRows, fetchTaxShipments, saveTaxShipment, deleteTaxShipment, taxIdentifyReady,
  TaxAdvice, fetchTaxAdvice, addTaxAdvice, linkTaxAdvice, deleteTaxAdvice, askTaxAdvisor,
} from '../services/tax';
import TaxHealthPanel from './TaxHealthPanel';
import TaxOrdersPanel from './TaxOrdersPanel';
import TaxExpensesPanel from './TaxExpensesPanel';
import TaxSettingsPanel from './TaxSettingsPanel';
import TaxImportPanel from './TaxImportPanel';
import TaxTransactionsPanel from './TaxTransactionsPanel';
import TaxShipmentsPanel from './TaxShipmentsPanel';
import TaxIdentifyPanel from './TaxIdentifyPanel';
import TaxExportPanel from './TaxExportPanel';
import TaxAdvisorPanel, { AdviceList } from './TaxAdvisorPanel';

/**
 * Admin → Tax.
 *
 * How much tax he is on course to pay for the year, what is driving it, and
 * which records are missing — so nothing bites at filing time (30 June).
 *
 * Orders are his invoices, read as they are: an import invoice is an AGENT
 * job (only the service fee is his income), a shop sale is STOCK (the whole
 * sale is turnover, the buying price its cost). Anything the invoice can't say
 * — eTIMS number, a corrected type, "cancelled", a shipping-only job — is kept
 * in the tax tables, never written back onto the invoice.
 *
 * ESTIMATES ONLY. The maths is in utils/taxEngine.ts, every rate is a setting.
 */

const money = (n: number) => `KES ${Math.round(n).toLocaleString('en-US')}`;
const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

export interface TaxStore {
  saveRow: (row: Partial<TaxOrderRow>) => Promise<TaxOrderRow>;
  deleteRow: (id: string) => Promise<void>;
  saveExpense: (e: Partial<TaxExpense>) => Promise<TaxExpense>;
  deleteExpense: (id: string) => Promise<void>;
  saveSettings: (s: TaxSettings) => Promise<void>;
  addDoc: (d: { orderKey?: string | null; expenseId?: string | null; shipmentId?: string | null; kind: DocumentKind; file?: File | null; note?: string }) => Promise<TaxDocument>;
  openDoc: (d: TaxDocument) => Promise<string>;
  deleteDoc: (d: TaxDocument) => Promise<void>;
  createImport: (kind: TaxImport['kind'], channel: string | null, file: File) => Promise<TaxImport>;
  insertTxns: (importId: string, txns: Omit<TaxTransaction, 'id'>[]) => Promise<TaxTransaction[]>;
  insertSheetOrders: (importId: string, rows: (Omit<TaxOrderRow, 'id'> & { importFingerprint: string })[]) => Promise<TaxOrderRow[]>;
  deleteImport: (imp: TaxImport) => Promise<void>;
  fillInvoices: (importId: string, fills: { invoiceId: string; rowId?: string; patch: Partial<TaxOrderRow> }[]) => Promise<TaxOrderRow[]>;
  tagTxn: (t: TaxTransaction, patch: { tag: TxnTag | null; orderKey?: string | null; matchMethod?: TaxTransaction['matchMethod'] }) =>
    Promise<{ txn: TaxTransaction; expense?: TaxExpense; removedExpense?: boolean }>;
  saveShipment: (sh: Omit<TaxShipment, 'id'> & { id?: string }) => Promise<TaxShipment>;
  deleteShipment: (id: string) => Promise<void>;
  askAdvisor: typeof askTaxAdvisor;
  addAdvice: (a: Omit<TaxAdvice, 'id' | 'createdAt'>) => Promise<TaxAdvice>;
  linkAdvice: (id: string, orderKey: string) => Promise<void>;
  deleteAdvice: (id: string) => Promise<void>;
}

/** Which record the health panel asked to open; n changes on every click so the same one can be reopened. */
export type TaxFocus = { ref: HealthRef; n: number } | null;

const TaxTab: React.FC<{
  invoices: Invoice[];
  products: Product[];
  /** Demo records only, nothing read from or saved to the database. For previews. */
  demo?: boolean;
}> = ({ invoices, products, demo }) => {
  const [settings, setSettings] = useState<TaxSettings>(DEFAULT_TAX_SETTINGS);
  const [rows, setRows] = useState<TaxOrderRow[]>(demo ? [...DEMO_ORDER_ROWS, ...DEMO_UNCLEAR_ROWS] : []);
  const [expenses, setExpenses] = useState<TaxExpense[]>(demo ? DEMO_EXPENSES : []);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(!demo);
  const [year, setYear] = useState(new Date().getFullYear());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [docs, setDocs] = useState<TaxDocument[]>(demo ? DEMO_DOCUMENTS : []);
  // Documents arrive with add_tax_documents.sql, a separate step from Phase 1 —
  // until it has run, everything else keeps working and only attaching waits.
  const [docsReady, setDocsReady] = useState(!!demo);
  const [focus, setFocus] = useState<TaxFocus>(null);
  const [txns, setTxns] = useState<TaxTransaction[]>(demo ? DEMO_TRANSACTIONS : []);
  const [imports, setImports] = useState<TaxImport[]>([]);
  // Imports arrive with add_tax_imports.sql — until then the rest keeps working.
  const [importsReady, setImportsReady] = useState(!!demo);
  const [shipments, setShipments] = useState<TaxShipment[]>(demo ? DEMO_SHIPMENTS : []);
  // Shipments arrive with add_tax_shipments.sql — until then the rest keeps working.
  const [shipmentsReady, setShipmentsReady] = useState(!!demo);
  // Answers to "To identify" arrive with add_tax_identify.sql.
  const [identifyReady, setIdentifyReady] = useState(!!demo);
  // The advisor's kept answers arrive with add_tax_advice.sql — it answers either way.
  const [advice, setAdvice] = useState<TaxAdvice[]>([]);
  const [adviceReady, setAdviceReady] = useState(!!demo);
  const [askAbout, setAskAbout] = useState<{ key: string; n: number } | null>(null);

  useEffect(() => {
    if (demo) return;
    let gone = false;
    Promise.all([fetchTaxSettings(), fetchTaxOrderRows(), fetchTaxExpenses()])
      .then(([s, r, e]) => { if (!gone) { setSettings(s); setRows(r); setExpenses(e); } })
      .catch(err => {
        if (gone) return;
        if (err instanceof TaxSetupNeeded) setSetupNeeded(true);
        else setLoadError(err.message || String(err));
      })
      .finally(() => { if (!gone) setLoading(false); });
    fetchTaxDocuments()
      .then(d => { if (!gone) { setDocs(d); setDocsReady(true); } })
      .catch(() => { /* not set up yet — attaching stays switched off */ });
    Promise.all([fetchTaxImports(), fetchTaxTransactions()])
      .then(([i, t]) => { if (!gone) { setImports(i); setTxns(t); setImportsReady(true); } })
      .catch(() => { /* not set up yet — importing stays switched off */ });
    fetchTaxShipments()
      .then(sh => { if (!gone) { setShipments(sh); setShipmentsReady(true); } })
      .catch(() => { /* not set up yet — shipments stay switched off */ });
    taxIdentifyReady().then(ok => { if (!gone) setIdentifyReady(ok); });
    fetchTaxAdvice()
      .then(a => { if (!gone) { setAdvice(a); setAdviceReady(true); } })
      .catch(() => { /* not set up yet — answers aren't kept */ });
    return () => { gone = true; };
  }, [demo]);

  // In demo mode every save stays in this page; nothing reaches the database.
  const store: TaxStore = useMemo(() => {
    const local = <T extends { id?: string }>(x: T) => ({ ...x, id: x.id || `local-${Date.now()}` }) as any;
    const wrap = <A extends any[], R>(real: (...a: A) => Promise<R>, fake: (...a: A) => R) =>
      (...a: A): Promise<R> => demo ? Promise.resolve(fake(...a)) : real(...a);
    return {
      saveRow: wrap(saveTaxOrderRow, local),
      deleteRow: wrap(deleteTaxOrderRow, () => undefined),
      saveExpense: wrap(saveTaxExpense, local),
      deleteExpense: wrap(deleteTaxExpense, () => undefined),
      saveSettings: wrap(saveTaxSettings, () => undefined),
      addDoc: wrap(addTaxDocument, d => ({
        id: `local-${Date.now()}`, orderKey: d.orderKey || null, expenseId: d.expenseId || null, shipmentId: d.shipmentId || null, kind: d.kind,
        filePath: d.file ? URL.createObjectURL(d.file) : null, fileName: d.file?.name || null,
        note: d.note || null, uploadedAt: new Date().toISOString(),
      })),
      openDoc: wrap(openTaxDocument, d => d.filePath || ''),
      deleteDoc: wrap(deleteTaxDocument, () => undefined),
      createImport: wrap(createTaxImport, (kind, channel, file) => {
        const imp = { id: `local-imp-${Date.now()}`, kind, channel, fileName: file.name, filePath: null, rowCount: 0, importedAt: new Date().toISOString() };
        setImports(prev => [imp, ...prev]);
        return imp;
      }),
      insertTxns: wrap(insertTaxTransactions, (importId, list) => {
        const added = list.map((t, i) => ({ ...t, id: `local-t-${Date.now()}-${i}`, importId }));
        setTxns(prev => [...added, ...prev]);
        setImports(prev => prev.map(x => x.id === importId ? { ...x, rowCount: added.length } : x));
        return added;
      }),
      insertSheetOrders: wrap(insertSheetOrders, (importId, list) => {
        const added = list.map(({ importFingerprint: _f, ...r }, i) => ({ ...r, id: `local-o-${Date.now()}-${i}`, importId } as TaxOrderRow));
        setRows(prev => [...added, ...prev]);
        setImports(prev => prev.map(x => x.id === importId ? { ...x, rowCount: added.length } : x));
        return added;
      }),
      fillInvoices: wrap(fillInvoiceRows, (importId, fills) => {
        const made = fills.map((f, i) => ({ ...f.patch, id: f.rowId || `local-f-${Date.now()}-${i}`, invoiceId: f.invoiceId,
          ...(f.rowId ? {} : { importId }) } as TaxOrderRow));
        setRows(prev => [...made.map(m => ({ ...(prev.find(r => r.id === m.id) || {}), ...m })), ...prev.filter(r => !made.some(m => m.id === r.id))]);
        return made;
      }),
      deleteImport: wrap(deleteTaxImport, imp => {
        setImports(prev => prev.filter(x => x.id !== imp.id));
        setRows(prev => prev.filter(r => r.importId !== imp.id));
        setTxns(prev => {
          const gone = new Set(prev.filter(t => t.importId === imp.id).map(t => t.id));
          setExpenses(es => es.filter(e => !e.sourcePaymentId || !gone.has(e.sourcePaymentId)));
          return prev.filter(t => t.importId !== imp.id);
        });
      }),
      tagTxn: wrap(tagTaxTransaction, (t, p) => {
        const txn = { ...t, tag: p.tag, orderKey: p.orderKey ?? null, matchMethod: p.orderKey ? (p.matchMethod || 'manual') : null };
        const expense = txn.tag === 'business_expense' && txn.direction === 'out' ? {
          id: `local-e-${t.id}`, date: t.date, amountKsh: t.amountKsh, channel: t.channel, category: guessExpenseCategory(t.description),
          description: t.description, tag: 'business' as const, hasEtimsWithMyPin: false, isImportWithCustomsRecord: false, sourcePaymentId: t.id,
        } as TaxExpense : undefined;
        return { txn, expense, removedExpense: !expense };
      }),
      saveShipment: wrap(saveTaxShipment, sh => ({ ...sh, id: sh.id || `local-ship-${Date.now()}` }) as TaxShipment),
      deleteShipment: wrap(deleteTaxShipment, () => undefined),
      // Demo answers are made up inside the advisor panel; this is never called in demo.
      askAdvisor: askTaxAdvisor,
      addAdvice: wrap(addTaxAdvice, a => ({ ...a, id: `local-adv-${Date.now()}`, createdAt: new Date().toISOString() })),
      linkAdvice: wrap(linkTaxAdvice, () => undefined),
      deleteAdvice: wrap(deleteTaxAdvice, () => undefined),
    };
  }, [demo]);

  const orders = useMemo(
    () => buildOrders(demo ? [] : invoices, products, rows, settings),
    [invoices, products, rows, settings, demo]);
  const y = useMemo(() => summariseYear(orders, expenses, settings, year), [orders, expenses, settings, year]);
  const health = useMemo(() => recordsHealth(orders, expenses, docs, settings, year, txns, shipments),
    [orders, expenses, docs, settings, year, txns, shipments]);
  const paidKeys = useMemo(() => paidOrderKeys(txns), [txns]);
  // The headline before the last import, so the panel can say what the import changed.
  const [healthBefore, setHealthBefore] = useState<number | null>(null);

  // After an import, or undoing one: read back what it changed. (Demo: everything is already in memory.)
  const reloadImported = async () => {
    setHealthBefore(headlineCount(health));
    if (demo) return;
    const [r, e, i, t] = await Promise.all([fetchTaxOrderRows(), fetchTaxExpenses(), fetchTaxImports(), fetchTaxTransactions()]);
    setRows(r); setExpenses(e); setImports(i); setTxns(t);
  };
  const txnTagged = (r: { txn: TaxTransaction; expense?: TaxExpense; removedExpense?: boolean }) => {
    setTxns(prev => prev.map(t => t.id === r.txn.id ? r.txn : t));
    if (r.expense) setExpenses(prev => [r.expense!, ...prev.filter(x => x.id !== r.expense!.id)]);
    else if (r.removedExpense) setExpenses(prev => prev.filter(x => x.sourcePaymentId !== r.txn.id));
  };
  const docAdded = (d: TaxDocument) => setDocs(prev => [d, ...prev]);
  const docDeleted = (id: string) => setDocs(prev => prev.filter(d => d.id !== id));

  const years = useMemo(() => {
    const set = new Set<number>([new Date().getFullYear()]);
    orders.forEach(o => { const n = Number(o.date.slice(0, 4)); if (n > 2000) set.add(n); });
    return [...set].sort((a, b) => b - a);
  }, [orders]);

  const isCurrentYear = year === new Date().getFullYear();
  const pass = settings.treatDisbursementsAsPassThrough;
  const totPct = Math.min(100, (y.turnover / settings.totLower) * 100);
  const barColour = y.totAlert === 2 ? 'bg-red-500' : y.totAlert === 1 ? 'bg-[#FF9900]' : 'bg-[#3D8593]';
  const totApplies = y.turnover > settings.totLower;

  const card = (children: React.ReactNode, extra = '') => (
    <div className={`bg-white rounded-2xl border border-neutral-100 p-5 ${extra}`}>{children}</div>
  );
  const label = (t: string) => <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">{t}</p>;

  const estimate = (title: string, ytd: number, projected: number, highlight: boolean, note: string, muted = false) => (
    <div className={`rounded-2xl p-4 border ${highlight ? 'border-[#3D8593] bg-teal-50/40' : 'border-neutral-100 bg-neutral-50/40'} ${muted ? 'opacity-60' : ''}`}>
      <p className="text-[10px] font-black uppercase tracking-wider text-gray-500 leading-snug">{title}</p>
      <p className={`text-2xl font-black tracking-tighter mt-2 ${highlight ? 'text-[#3D8593]' : 'text-gray-900'}`}>{money(ytd)}</p>
      {isCurrentYear && <p className="text-[11px] font-bold text-gray-400 mt-0.5">on course for {money(projected)} by 31 Dec</p>}
      <p className="text-[11px] text-gray-500 mt-2 leading-snug">{note}</p>
      {highlight && <p className="text-[9px] font-black uppercase tracking-widest text-[#3D8593] mt-2">The larger — plan for this</p>}
    </div>
  );

  return (
    <div className="space-y-8 animate-in fade-in duration-700">
      <div className="flex flex-wrap justify-between items-end gap-4 px-1">
        <div>
          <h2 className="text-3xl font-black text-gray-900 tracking-tighter uppercase italic">
            Tax <span className="text-[#3D8593]">Tracker</span>
          </h2>
          <p className="text-[11px] font-bold text-gray-400 mt-1.5 max-w-xl leading-relaxed">
            How much tax you are on course to pay for {year}, what is driving it, and what records are missing.
            Read straight from your invoices — nothing to type twice.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={year}
            onChange={e => setYear(Number(e.target.value))}
            className="px-4 py-2.5 rounded-2xl bg-white border border-neutral-200 text-[12px] font-black text-gray-800"
          >
            {years.map(yr => <option key={yr} value={yr}>{yr} tax year</option>)}
          </select>
        </div>
      </div>

      <div className="flex items-start gap-3 bg-neutral-900 text-white rounded-2xl p-4">
        <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#7cc7d3]" />
        <p className="text-[12px] font-bold leading-relaxed">
          Estimates only — not tax advice. Confirm with an accountant/KRA before filing.
        </p>
      </div>

      {demo && (
        <p className="text-[11px] font-bold text-[#3D8593] px-1">Demo records — made-up numbers, nothing is saved.</p>
      )}

      {!loading && !setupNeeded && !ownerPin(settings) && (
        <p className="text-[11px] font-bold text-[#c77700] px-1">
          Your KRA PIN isn't set yet.{' '}
          <button className="underline" onClick={() => { setSettingsOpen(true); setTimeout(() => document.getElementById('tax-settings')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }}>Add it in Settings</button>
          {' '}— it's shown next to every "with my PIN" check.
        </p>
      )}

      {setupNeeded && (
        <div className="flex items-start gap-3 bg-amber-50 border border-amber-100 rounded-2xl p-4">
          <AlertTriangle className="w-4 h-4 text-[#FF9900] shrink-0 mt-0.5" />
          <p className="text-[12px] font-medium text-amber-900/80 leading-relaxed">
            <strong>One step left to switch on saving.</strong> Run <code>add_tax_tracker.sql</code> in Supabase → SQL Editor.
            Until then the figures below are read from your invoices with the default rates, but eTIMS numbers,
            expenses and settings can't be saved.
          </p>
        </div>
      )}
      {loadError && (
        <div className="bg-red-50 border border-red-100 rounded-2xl p-4 text-[12px] font-bold text-red-700">
          Couldn't load the tax records: {loadError}
        </div>
      )}
      {loading && <p className="text-[12px] font-bold text-gray-400 px-1">Loading…</p>}

      {/* --- Headline row ------------------------------------------------- */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {card(<>
          <div className="flex items-center justify-between">
            {label(`Turnover ${year}`)}
            <TrendingUp className="w-4 h-4 text-gray-300" />
          </div>
          <p className="text-3xl font-black tracking-tighter mt-2 text-gray-900">{money(y.turnover)}</p>
          <p className="text-[11px] font-bold text-gray-400 mt-1">
            {pass ? 'your fees + shipping margins + stock sales' : 'everything received, client money included'}
          </p>
          <div className="mt-4">
            <div className="h-2.5 rounded-full bg-neutral-100 overflow-hidden">
              <div className={`h-full rounded-full ${barColour}`} style={{ width: `${totPct}%` }} />
            </div>
            <div className="flex justify-between text-[10px] font-bold text-gray-400 mt-1.5">
              <span>0</span>
              <span>{money(settings.totLower)} Turnover Tax line</span>
            </div>
            <p className={`text-[11px] font-bold mt-2 ${y.totAlert === 2 ? 'text-red-600' : y.totAlert === 1 ? 'text-[#c77700]' : 'text-gray-500'}`}>
              {y.totAlert === 2
                ? `Over the line by ${money(y.turnover - settings.totLower)}. Ask your accountant whether TOT applies to you.`
                : `${money(settings.totLower - y.turnover)} below the line.`}
              {' '}Upper limit {money(settings.totUpper)}.
            </p>
          </div>
          {pass && y.grossTurnover > y.turnover && (
            <p className="text-[11px] text-gray-500 mt-3 leading-snug border-t border-neutral-100 pt-3">
              Counting the client money that passes through you too, turnover would be <strong>{money(y.grossTurnover)}</strong>
              {y.grossTurnover > settings.totLower ? ' — over the TOT line.' : '.'} That's why the agent paperwork matters.
            </p>
          )}
        </>)}

        {card(<>
          {label(`Profit ${year}`)}
          <p className="text-3xl font-black tracking-tighter mt-2 text-gray-900">{money(y.profitVerified)}</p>
          <p className="text-[11px] font-bold text-gray-400 mt-1">counting only costs you can prove</p>
          <p className="text-[13px] font-black text-gray-700 mt-3">{money(y.profitIfAllAllowed)}</p>
          <p className="text-[11px] font-bold text-gray-400">if every cost is accepted</p>
          <div className="text-[11px] text-gray-500 mt-3 border-t border-neutral-100 pt-3 space-y-1">
            <p>Fees {money(y.agentIncome)} · shipping margins {money(y.shippingIncome)}</p>
            <p>Stock sales {money(y.stockRevenue)} − stock cost {money(y.stockCogs)}</p>
            <p>Costs with proof {money(y.expensesVerified)} · <span className={y.expensesUnverified ? 'text-[#c77700] font-bold' : ''}>at risk {money(y.expensesUnverified)}</span></p>
          </div>
          {(y.costMissingCount > 0 || y.feeMissingCount > 0) && (
            <p className="text-[11px] font-bold text-[#c77700] mt-3 leading-snug">
              {y.costMissingCount > 0 && <>{y.costMissingCount} stock sale{y.costMissingCount === 1 ? '' : 's'} with no cost recorded (profit looks higher than it is). </>}
              {y.feeMissingCount > 0 && <>{y.feeMissingCount} agent order{y.feeMissingCount === 1 ? '' : 's'} with no fee recorded.</>}
            </p>
          )}
        </>)}

        {card(<>
          <div className="flex items-center justify-between">
            {label('Filing deadline')}
            <CalendarClock className="w-4 h-4 text-gray-300" />
          </div>
          <p className="text-3xl font-black tracking-tighter mt-2 text-gray-900">
            {y.daysToDeadline} <span className="text-lg">days</span>
          </p>
          <p className="text-[11px] font-bold text-gray-400 mt-1">{year} return due {fmtDate(y.filingDeadline)}</p>
          <div className="mt-4 border-t border-neutral-100 pt-4">
            <div className="flex items-center gap-2">
              <PiggyBank className="w-4 h-4 text-[#3D8593]" />
              {label('Set aside each month')}
            </div>
            <p className="text-2xl font-black tracking-tighter mt-2 text-[#3D8593]">{money(y.suggestedMonthlySetAside)}</p>
            <p className="text-[11px] text-gray-500 mt-1 leading-snug">
              {y.suggestedMonthlySetAside > 0
                ? <>for the next {y.monthsToDeadline} month{y.monthsToDeadline === 1 ? '' : 's'}, to have {money(y.higherEstimate)} ready
                  {settings.setAsideSoFarKsh > 0 && <> (you've put aside {money(settings.setAsideSoFarKsh)} already)</>}.</>
                : 'Nothing more to put aside on the current estimate.'}
            </p>
          </div>
        </>)}
      </div>

      {/* --- Estimates ---------------------------------------------------- */}
      {card(<>
        <div className="flex items-center gap-2 mb-4">
          <Scale className="w-4 h-4 text-[#3D8593]" />
          {label(`Estimated tax for ${year}`)}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {estimate('Income tax estimate (provable costs only)',
            y.incomeTaxVerified, y.projection.incomeTaxVerified, y.higherIs === 'income_tax' && y.higherEstimate > 0,
            `On profit of ${money(y.profitVerified)}, after ${money(settings.personalRelief)} personal relief. Profit up to ${money(settings.bands[0]?.upTo || 0)} a year pays nothing.`)}
          {estimate('Income tax estimate (if all costs accepted)',
            y.incomeTaxIfAllAllowed, y.projection.incomeTaxIfAllAllowed, false,
            `If KRA accepts the ${money(y.expensesUnverified)} of costs without an eTIMS invoice.`)}
          {estimate('Turnover Tax estimate (if TOT applies)',
            y.totTax, y.projection.totTax, y.higherIs === 'tot' && y.higherEstimate > 0,
            totApplies
              ? `${(settings.totRate * 100).toFixed(1)}% of ${money(y.turnover)} turnover, costs not deductible. You're not registered for TOT — ask your accountant.`
              : `Zero: turnover is under ${money(settings.totLower)}. Would be ${(settings.totRate * 100).toFixed(1)}% of turnover above it.`,
            !totApplies && y.projection.totTax === 0)}
        </div>
        {isCurrentYear && (
          <p className="text-[11px] text-gray-400 mt-4 leading-snug">
            "On course for" scales what's in so far by the share of the year gone ({y.projection.daysElapsed} of {y.projection.daysInYear} days):
            projected turnover {money(y.projection.turnover)}, projected profit {money(y.projection.profitVerified)}.
          </p>
        )}
      </>)}

      <TaxHealthPanel flags={health} year={year} before={healthBefore} onOpen={ref => setFocus(f => ({ ref, n: (f?.n || 0) + 1 }))} />

      <TaxIdentifyPanel orders={orders} txns={txns} settings={settings} year={year} ready={identifyReady && !setupNeeded} store={store}
        onRowSaved={row => setRows(prev => [{ ...(prev.find(r => r.id === row.id) || {}), ...row }, ...prev.filter(r => r.id !== row.id)])} />

      <TaxAdvisorPanel orders={orders} expenses={expenses} settings={settings} summary={y} health={health} year={year}
        store={store} demo={demo} canSave={!setupNeeded} logReady={adviceReady} advice={advice} askAbout={askAbout}
        onAdviceAdded={a => setAdvice(prev => [a, ...prev])}
        onAdviceLinked={(id, key) => setAdvice(prev => prev.map(a => (a.id === id ? { ...a, orderKey: key } : a)))}
        onAdviceDeleted={id => setAdvice(prev => prev.filter(a => a.id !== id))}
        onRowSaved={row => setRows(prev => [row, ...prev.filter(r => r.id !== row.id)])} />

      <TaxImportPanel orders={orders} settings={settings} imports={imports} ready={importsReady} store={store} onChanged={reloadImported} />

      <TaxOrdersPanel
        orders={orders}
        rows={rows}
        settings={settings}
        year={year}
        canSave={!setupNeeded}
        store={store}
        docs={docs}
        docsReady={docsReady}
        paidKeys={paidKeys}
        refReady={importsReady}
        onDocAdded={docAdded}
        onDocDeleted={docDeleted}
        focus={focus}
        onRowSaved={row => setRows(prev => [row, ...prev.filter(r => r.id !== row.id)])}
        onRowDeleted={id => setRows(prev => prev.filter(r => r.id !== id))}
        orderExtras={o => {
          const mine = advice.filter(a => a.orderKey === o.key);
          return (
            <div className="mt-4 rounded-xl border border-neutral-100 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Advisor's answers about this order ({mine.length})</p>
                <button onClick={() => setAskAbout(a => ({ key: o.key, n: (a?.n || 0) + 1 }))}
                  className="text-[10px] font-black uppercase tracking-wider text-[#3D8593] hover:underline">Ask about this order</button>
              </div>
              {mine.length > 0 && <div className="mt-2"><AdviceList items={mine} orders={orders} compact /></div>}
            </div>
          );
        }}
      />

      <TaxShipmentsPanel shipments={shipments} orders={orders} year={year} ready={shipmentsReady && docsReady} store={store} ownerPin={ownerPin(settings)}
        docs={docs} onDocAdded={docAdded} onDocDeleted={docDeleted} focus={focus}
        onSaved={sh => setShipments(prev => [sh, ...prev.filter(x => x.id !== sh.id)])}
        onDeleted={id => setShipments(prev => prev.filter(x => x.id !== id))} />

      <TaxExpensesPanel
        ownerPin={ownerPin(settings)}
        expenses={expenses}
        orders={orders}
        year={year}
        canSave={!setupNeeded}
        store={store}
        docs={docs}
        docsReady={docsReady}
        onDocAdded={docAdded}
        onDocDeleted={docDeleted}
        focus={focus}
        onSaved={e => setExpenses(prev => [e, ...prev.filter(x => x.id !== e.id)])}
        onDeleted={id => setExpenses(prev => prev.filter(x => x.id !== id))}
      />

      <TaxTransactionsPanel txns={txns} orders={orders} settings={settings} year={year} ready={importsReady}
        store={store} onTagged={txnTagged} focus={focus} />

      <TaxExportPanel key={year} orders={orders} expenses={expenses} docs={docs} health={health} settings={settings} year={year} demo={demo} />

      {/* --- Accountant + settings --------------------------------------- */}
      {card(<>
        {label('To confirm with your accountant')}
        <ol className="mt-3 space-y-2 text-[12px] text-gray-700 leading-relaxed list-decimal pl-5">
          <li>Is agent income only your fees, with the client's item cost and shipping left out? <span className="text-gray-400">(This is the "client money passes through" setting — currently {pass ? 'ON' : 'OFF'}.)</span></li>
          <li>Does Turnover Tax apply to your {year} income? You are registered only for Resident Individual income tax.</li>
          <li>Can your shipping agent declare imports under your PIN, or give eTIMS invoices with your PIN for freight and clearing?</li>
          <li>Sales before eTIMS ({fmtDate(settings.etimsStartDate)}) are still taxable for {year} — records come from invoices, Till and bank statements.</li>
        </ol>
      </>)}

      <div id="tax-settings" className="bg-white rounded-2xl border border-neutral-100">
        <button
          onClick={() => setSettingsOpen(o => !o)}
          className="w-full flex items-center justify-between p-5"
        >
          {label('Tax settings — your KRA PIN, rates, bands, exchange rates')}
          <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform ${settingsOpen ? 'rotate-180' : ''}`} />
        </button>
        {settingsOpen && (
          <div className="px-5 pb-5">
            <TaxSettingsPanel
              settings={settings}
              canSave={!setupNeeded}
              onSave={async s => { await store.saveSettings(s); setSettings(s); }}
            />
          </div>
        )}
      </div>
    </div>
  );
};

export default TaxTab;
