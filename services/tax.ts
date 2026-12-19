import { supabase } from '../lib/supabase';
import {
  DEFAULT_TAX_SETTINGS, TaxSettings, TaxOrderRow, TaxExpense,
} from '../utils/taxEngine';
import type { TaxDocument, DocumentKind } from '../utils/taxHealth';
import { guessExpenseCategory } from '../utils/taxImport';
import type { TaxTransaction, TxnTag } from '../utils/taxImport';
import type { TaxShipment, ShipmentLink } from '../utils/taxShipments';

/**
 * Reading and saving the tax tracker's three private tables (add_tax_tracker.sql).
 *
 * Until that file has been run in Supabase, the tables don't exist. The Tax tab
 * still works — it reads the invoices and uses the default rates — and says so,
 * instead of failing. `TaxSetupNeeded` is how it knows.
 */

export class TaxSetupNeeded extends Error {
  constructor() { super('The tax tables are not set up yet — run add_tax_tracker.sql in Supabase.'); }
}

const missingTable = (e: any) => e && (e.code === 'PGRST205' || e.code === '42P01');
const fail = (e: any): never => { throw missingTable(e) ? new TaxSetupNeeded() : new Error(e?.message || String(e)); };

// --- settings ----------------------------------------------------------------

/** Stored values laid over the defaults, so a setting added later still has a value. */
export const fetchTaxSettings = async (): Promise<TaxSettings> => {
  const { data, error } = await supabase.from('tax_settings').select('settings').eq('id', 1).maybeSingle();
  if (error) fail(error);
  return { ...DEFAULT_TAX_SETTINGS, ...((data?.settings as Partial<TaxSettings>) || {}) };
};

export const saveTaxSettings = async (s: TaxSettings): Promise<void> => {
  const { error } = await supabase.from('tax_settings')
    .upsert({ id: 1, settings: s, updated_at: new Date().toISOString() });
  if (error) fail(error);
};

// --- orders -------------------------------------------------------------------

const ORDER_COLS: [keyof TaxOrderRow, string][] = [
  ['invoiceId', 'invoice_id'], ['date', 'date'], ['clientName', 'client_name'], ['clientKraPin', 'client_kra_pin'],
  ['type', 'type'], ['description', 'description'], ['status', 'status'],
  ['itemCostKsh', 'item_cost_ksh'], ['passthroughShippingKsh', 'passthrough_shipping_ksh'],
  ['serviceFeeKsh', 'service_fee_ksh'], ['personalFeeKsh', 'personal_fee_ksh'],
  ['salePriceKsh', 'sale_price_ksh'], ['qty', 'qty'], ['unitLandedCostKsh', 'unit_landed_cost_ksh'],
  ['clientChargeKsh', 'client_charge_ksh'], ['agentChargeKsh', 'agent_charge_ksh'],
  ['etimsInvoiceNo', 'etims_invoice_no'], ['etimsAmountKsh', 'etims_amount_ksh'], ['etimsIssuedAt', 'etims_issued_at'],
  ['excluded', 'excluded'], ['notes', 'notes'], ['customsUnderMyPin', 'customs_under_my_pin'],
  ['receivedKsh', 'received_ksh'], ['importId', 'import_id'], ['paymentRef', 'payment_ref'],
  ['identifyStatus', 'identify_status'], ['linkedOrderKey', 'linked_order_key'],
];
const NUMERIC = new Set(['item_cost_ksh', 'passthrough_shipping_ksh', 'service_fee_ksh', 'personal_fee_ksh',
  'sale_price_ksh', 'qty', 'unit_landed_cost_ksh', 'client_charge_ksh', 'agent_charge_ksh', 'etims_amount_ksh', 'received_ksh']);

const rowFromDb = (r: any): TaxOrderRow => {
  const out: any = { id: r.id };
  for (const [k, col] of ORDER_COLS) {
    const v = r[col];
    out[k] = v == null ? null : NUMERIC.has(col) ? Number(v) : v;
  }
  return out;
};

const rowToDb = (row: Partial<TaxOrderRow>) => {
  const out: any = {};
  for (const [k, col] of ORDER_COLS) if (k in row) {
    const v = (row as any)[k];
    out[col] = v === '' || v === undefined ? null : v;
  }
  return out;
};

export const fetchTaxOrderRows = async (): Promise<TaxOrderRow[]> => {
  const { data, error } = await supabase.from('tax_orders').select('*').order('created_at', { ascending: false });
  if (error) fail(error);
  return (data || []).map(rowFromDb);
};

/** Insert (no id) or update (id). One row per invoice — enforced by the table. */
export const saveTaxOrderRow = async (row: Partial<TaxOrderRow>): Promise<TaxOrderRow> => {
  const body = { ...rowToDb(row), updated_at: new Date().toISOString() };
  const q = row.id
    ? supabase.from('tax_orders').update(body).eq('id', row.id).select('*').single()
    : supabase.from('tax_orders').insert(body).select('*').single();
  const { data, error } = await q;
  if (error) fail(error);
  return rowFromDb(data);
};

/** Has add_tax_identify.sql run? (Answers to "To identify" need its two columns.) */
export const taxIdentifyReady = async (): Promise<boolean> => {
  const { error } = await supabase.from('tax_orders').select('identify_status, linked_order_key').limit(1);
  return !error;
};

export const deleteTaxOrderRow = async (id: string): Promise<void> => {
  const { error } = await supabase.from('tax_orders').delete().eq('id', id);
  if (error) fail(error);
};

// --- expenses -----------------------------------------------------------------

const expenseFromDb = (r: any): TaxExpense => ({
  id: r.id, date: r.date, amountKsh: Number(r.amount_ksh) || 0, channel: r.channel, category: r.category,
  description: r.description || '', orderKey: r.order_key || null,
  hasEtimsWithMyPin: !!r.has_etims_with_my_pin, isImportWithCustomsRecord: !!r.is_import_with_customs_record,
  tag: r.tag, sourcePaymentId: r.source_payment_id || null,
});

export const fetchTaxExpenses = async (): Promise<TaxExpense[]> => {
  const { data, error } = await supabase.from('tax_expenses').select('*').order('date', { ascending: false });
  if (error) fail(error);
  return (data || []).map(expenseFromDb);
};

export const saveTaxExpense = async (e: Partial<TaxExpense>): Promise<TaxExpense> => {
  const body = {
    date: e.date, amount_ksh: e.amountKsh, channel: e.channel, category: e.category,
    description: e.description || null, order_key: e.orderKey || null,
    has_etims_with_my_pin: !!e.hasEtimsWithMyPin, is_import_with_customs_record: !!e.isImportWithCustomsRecord,
    tag: e.tag,
  };
  const q = e.id
    ? supabase.from('tax_expenses').update(body).eq('id', e.id).select('*').single()
    : supabase.from('tax_expenses').insert(body).select('*').single();
  const { data, error } = await q;
  if (error) fail(error);
  return expenseFromDb(data);
};

export const deleteTaxExpense = async (id: string): Promise<void> => {
  const { error } = await supabase.from('tax_expenses').delete().eq('id', id);
  if (error) fail(error);
};

// --- documents (add_tax_documents.sql) -----------------------------------------

const BUCKET = 'tax-documents';
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED = /^(application\/pdf|image\/(jpeg|png|webp|heic))$/;

const docFromDb = (r: any): TaxDocument => ({
  id: r.id, orderKey: r.order_key, expenseId: r.expense_id, shipmentId: r.shipment_id || null, kind: r.kind,
  filePath: r.file_path, fileName: r.file_name, note: r.note, uploadedAt: r.uploaded_at,
});

export const fetchTaxDocuments = async (): Promise<TaxDocument[]> => {
  const { data, error } = await supabase.from('tax_documents').select('*').order('uploaded_at', { ascending: false });
  if (error) fail(error);
  return (data || []).map(docFromDb);
};

/**
 * Attach a document: upload the file (if there is one) into the private bucket,
 * then record it. The stored file name is random — the client's name never
 * goes into a path — and the real name is kept in the private table.
 */
export const addTaxDocument = async (d: {
  orderKey?: string | null; expenseId?: string | null; shipmentId?: string | null; kind: DocumentKind; file?: File | null; note?: string;
}): Promise<TaxDocument> => {
  let filePath: string | null = null;
  if (d.file) {
    if (d.file.size > MAX_BYTES) throw new Error('That file is over 10MB — save it smaller and try again.');
    if (!ALLOWED.test(d.file.type)) throw new Error('Only PDF or photo files (JPG, PNG, WebP, HEIC).');
    const ext = (d.file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
    const rand = Array.from(crypto.getRandomValues(new Uint8Array(8))).map(b => b.toString(16).padStart(2, '0')).join('');
    const folder = d.orderKey ? d.orderKey.replace(':', '-') : d.shipmentId ? `shipment-${d.shipmentId}` : `expense-${d.expenseId}`;
    filePath = `${folder}/${Date.now()}-${rand}.${ext}`;
    const up = await supabase.storage.from(BUCKET).upload(filePath, d.file, { contentType: d.file.type, upsert: false });
    if (up.error) throw new Error(/bucket/i.test(up.error.message)
      ? 'Document storage is not set up yet — run add_tax_documents.sql.' : up.error.message);
  }
  const { data, error } = await supabase.from('tax_documents').insert({
    order_key: d.orderKey || null, expense_id: d.expenseId || null, kind: d.kind,
    ...(d.shipmentId ? { shipment_id: d.shipmentId } : {}),
    file_path: filePath, file_name: d.file?.name || null, note: d.note?.trim() || null,
  }).select('*').single();
  if (error) {
    // Don't leave an orphaned file behind if the record couldn't be written.
    if (filePath) await supabase.storage.from(BUCKET).remove([filePath]);
    fail(error);
  }
  return docFromDb(data);
};

/** A link to the file that works for one minute. */
export const openTaxDocument = async (doc: TaxDocument): Promise<string> => {
  if (!doc.filePath) throw new Error('No file was uploaded for this one.');
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(doc.filePath, 60);
  if (error || !data?.signedUrl) throw new Error(error?.message || 'Could not open the file.');
  return data.signedUrl;
};

export const deleteTaxDocument = async (doc: TaxDocument): Promise<void> => {
  if (doc.filePath) {
    const { error } = await supabase.storage.from(BUCKET).remove([doc.filePath]);
    if (error) throw new Error(error.message);
  }
  const { error } = await supabase.from('tax_documents').delete().eq('id', doc.id);
  if (error) fail(error);
};

// --- imports and statement lines (add_tax_imports.sql) ---------------------------

export interface TaxImport {
  id: string;
  kind: 'invoice_sheet' | 'statement';
  channel?: string | null;
  fileName?: string | null;
  filePath?: string | null;
  rowCount: number;
  importedAt: string;
}

const importFromDb = (r: any): TaxImport => ({
  id: r.id, kind: r.kind, channel: r.channel, fileName: r.file_name, filePath: r.file_path,
  rowCount: r.row_count || 0, importedAt: r.imported_at,
});

const txnFromDb = (r: any): TaxTransaction => ({
  id: r.id, date: r.date, amountKsh: Number(r.amount_ksh) || 0, direction: r.direction, channel: r.channel,
  description: r.description || '', reference: r.reference, tag: r.tag, orderKey: r.order_key,
  matchMethod: r.match_method, originalAmount: r.original_amount == null ? null : Number(r.original_amount),
  currency: r.currency, importId: r.import_id, fingerprint: r.fingerprint,
});

/** PostgREST hands back 1,000 rows at most per request; statements run longer. */
const fetchAll = async (table: string, order: string): Promise<any[]> => {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select('*').order(order, { ascending: false }).range(from, from + 999);
    if (error) fail(error);
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
};

export const fetchTaxImports = async (): Promise<TaxImport[]> => (await fetchAll('tax_imports', 'imported_at')).map(importFromDb);
export const fetchTaxTransactions = async (): Promise<TaxTransaction[]> => (await fetchAll('tax_payments', 'date')).map(txnFromDb);

/** Record the import and keep the original file, privately. */
export const createTaxImport = async (kind: TaxImport['kind'], channel: string | null, file: File): Promise<TaxImport> => {
  let filePath: string | null = null;
  const ext = (file.name.split('.').pop() || 'csv').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(8))).map(b => b.toString(16).padStart(2, '0')).join('');
  const path = `imports/${Date.now()}-${rand}.${ext}`;
  const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type || 'text/csv', upsert: false });
  if (!up.error) filePath = path; // keeping the original is a nicety; the import itself doesn't depend on it
  const { data, error } = await supabase.from('tax_imports')
    .insert({ kind, channel, file_name: file.name, file_path: filePath }).select('*').single();
  if (error) { if (filePath) await supabase.storage.from(BUCKET).remove([filePath]); fail(error); }
  return importFromDb(data);
};

const chunks = <T,>(list: T[], size = 400): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Save statement lines. Lines already imported (same channel + fingerprint) are skipped, not doubled. */
export const insertTaxTransactions = async (importId: string, txns: Omit<TaxTransaction, 'id'>[]): Promise<TaxTransaction[]> => {
  const saved: TaxTransaction[] = [];
  for (const part of chunks(txns)) {
    const { data, error } = await supabase.from('tax_payments').upsert(part.map(t => ({
      import_id: importId, date: t.date, amount_ksh: t.amountKsh, direction: t.direction, channel: t.channel,
      description: t.description || null, reference: t.reference || null, tag: t.tag, order_key: t.orderKey || null,
      match_method: t.matchMethod || null, original_amount: t.originalAmount ?? null, currency: t.currency || null,
      fingerprint: t.fingerprint,
    })), { onConflict: 'channel,fingerprint', ignoreDuplicates: true }).select('*');
    if (error) fail(error);
    saved.push(...(data || []).map(txnFromDb));
  }
  await supabase.from('tax_imports').update({ row_count: saved.length }).eq('id', importId);
  return saved;
};

/** Save invoice-sheet rows as orders. A row imported before (same fingerprint) is skipped. */
export const insertSheetOrders = async (
  importId: string, rows: (Omit<TaxOrderRow, 'id'> & { importFingerprint: string })[],
): Promise<TaxOrderRow[]> => {
  const saved: TaxOrderRow[] = [];
  for (const part of chunks(rows)) {
    const { data, error } = await supabase.from('tax_orders').upsert(part.map(r => ({
      ...rowToDb({ ...r, importId }), import_fingerprint: r.importFingerprint,
    })), { onConflict: 'import_fingerprint', ignoreDuplicates: true }).select('*');
    if (error) fail(error);
    saved.push(...(data || []).map(rowFromDb));
  }
  await supabase.from('tax_imports').update({ row_count: saved.length }).eq('id', importId);
  return saved;
};

/** Undo an import: its lines, its orders and any expenses made from its lines all go, with the file. */
export const deleteTaxImport = async (imp: TaxImport): Promise<void> => {
  const { error } = await supabase.from('tax_imports').delete().eq('id', imp.id);
  if (error) fail(error);
  if (imp.filePath) await supabase.storage.from(BUCKET).remove([imp.filePath]);
};

/**
 * Tag a statement line. Tagged "business cost", it becomes an expense (with a
 * guessed category he can change); tagged anything else, that expense goes.
 */
export const tagTaxTransaction = async (
  t: TaxTransaction, patch: { tag: TxnTag | null; orderKey?: string | null; matchMethod?: TaxTransaction['matchMethod'] },
): Promise<{ txn: TaxTransaction; expense?: TaxExpense; removedExpense?: boolean }> => {
  const { data, error } = await supabase.from('tax_payments').update({
    tag: patch.tag, order_key: patch.orderKey ?? null, match_method: patch.orderKey ? (patch.matchMethod || 'manual') : null,
  }).eq('id', t.id).select('*').single();
  if (error) fail(error);
  const txn = txnFromDb(data);
  if (txn.tag === 'business_expense' && txn.direction === 'out') {
    const { data: existing } = await supabase.from('tax_expenses').select('*').eq('source_payment_id', t.id).maybeSingle();
    if (existing) return { txn, expense: expenseFromDb(existing) };
    const { data: e, error: e2 } = await supabase.from('tax_expenses').insert({
      date: txn.date, amount_ksh: txn.amountKsh, channel: txn.channel, category: guessExpenseCategory(txn.description),
      description: txn.description || null, tag: 'business', source_payment_id: t.id,
      has_etims_with_my_pin: false, is_import_with_customs_record: false,
    }).select('*').single();
    if (e2) fail(e2);
    return { txn, expense: expenseFromDb(e) };
  }
  const { data: gone } = await supabase.from('tax_expenses').delete().eq('source_payment_id', t.id).select('id');
  return { txn, removedExpense: !!(gone && gone.length) };
};

/**
 * Fill in dashboard invoices from his sheet: cost & fee, payment code. His
 * existing tax row for an invoice is updated (and stays if the import is
 * undone); where there was none, a new row is made and tied to the import,
 * so Undo puts the invoice back exactly as it was.
 */
export const fillInvoiceRows = async (
  importId: string, fills: { invoiceId: string; rowId?: string; patch: Partial<TaxOrderRow> }[],
): Promise<TaxOrderRow[]> => {
  const saved: TaxOrderRow[] = [];
  for (const f of fills) {
    const q = f.rowId
      ? supabase.from('tax_orders').update(rowToDb(f.patch)).eq('id', f.rowId)
      : supabase.from('tax_orders').insert({ ...rowToDb({ ...f.patch, invoiceId: f.invoiceId, importId }) });
    const { data, error } = await q.select('*').single();
    if (error) fail(error);
    saved.push(rowFromDb(data));
  }
  return saved;
};

// --- shipments (add_tax_shipments.sql) ------------------------------------------

const num = (v: any) => (v == null ? null : Number(v));
const linkFromDb = (r: any): ShipmentLink => ({
  id: r.id, orderKey: r.order_key, cbm: num(r.cbm), weightKg: num(r.weight_kg), overrideKsh: num(r.override_ksh),
});
const shipmentFromDb = (r: any): TaxShipment => ({
  id: r.id, date: r.date, agent: r.agent || '', mode: r.mode, cbm: num(r.cbm), weightKg: num(r.weight_kg),
  amountKsh: Number(r.amount_ksh) || 0, agentInvoiceRef: r.agent_invoice_ref, receiptRef: r.receipt_ref,
  agentEtimsWithMyPin: !!r.agent_etims_with_my_pin, notes: r.notes,
  links: (r.tax_shipment_links || []).map(linkFromDb),
});

export const fetchTaxShipments = async (): Promise<TaxShipment[]> => {
  const { data, error } = await supabase.from('tax_shipments').select('*, tax_shipment_links(*)').order('date', { ascending: false });
  if (error) fail(error);
  return (data || []).map(shipmentFromDb);
};

/**
 * Save a shipment and its list of orders. Orders still on the list are
 * updated in place, new ones added, and ones taken off the list removed.
 */
export const saveTaxShipment = async (sh: Omit<TaxShipment, 'id'> & { id?: string }): Promise<TaxShipment> => {
  const row = {
    date: sh.date, agent: sh.agent || null, mode: sh.mode, cbm: sh.cbm ?? null, weight_kg: sh.weightKg ?? null,
    amount_ksh: sh.amountKsh || 0, agent_invoice_ref: sh.agentInvoiceRef || null, receipt_ref: sh.receiptRef || null,
    agent_etims_with_my_pin: !!sh.agentEtimsWithMyPin, notes: sh.notes || null,
  };
  const q = sh.id && !sh.id.startsWith('local-')
    ? supabase.from('tax_shipments').update(row).eq('id', sh.id)
    : supabase.from('tax_shipments').insert(row);
  const { data, error } = await q.select('*').single();
  if (error) fail(error);
  const id = data.id as string;
  if (sh.links.length) {
    const { error: e2 } = await supabase.from('tax_shipment_links').upsert(sh.links.map(l => ({
      shipment_id: id, order_key: l.orderKey, cbm: l.cbm ?? null, weight_kg: l.weightKg ?? null, override_ksh: l.overrideKsh ?? null,
    })), { onConflict: 'shipment_id,order_key' });
    if (e2) fail(e2);
  }
  const keep = sh.links.map(l => l.orderKey);
  let del = supabase.from('tax_shipment_links').delete().eq('shipment_id', id);
  if (keep.length) del = del.not('order_key', 'in', `(${keep.map(k => `"${k.replace(/"/g, '')}"`).join(',')})`);
  const { error: e3 } = await del;
  if (e3) fail(e3);
  const { data: back, error: e4 } = await supabase.from('tax_shipments').select('*, tax_shipment_links(*)').eq('id', id).single();
  if (e4) fail(e4);
  return shipmentFromDb(back);
};

/** Delete a shipment; its order links and attached papers go with it. */
export const deleteTaxShipment = async (id: string): Promise<void> => {
  const { data: docs } = await supabase.from('tax_documents').select('file_path').eq('shipment_id', id);
  const files = (docs || []).map((d: any) => d.file_path).filter(Boolean);
  const { error } = await supabase.from('tax_shipments').delete().eq('id', id);
  if (error) fail(error);
  if (files.length) await supabase.storage.from(BUCKET).remove(files);
};

// --- the advisor (add_tax_advice.sql) ------------------------------------------------

export interface TaxAdvice {
  id: string;
  createdAt: string;
  orderKey: string | null;
  question: string;
  answer: string;
  deal: Record<string, unknown> | null;
  year: number | null;
}

const adviceFromDb = (r: any): TaxAdvice => ({
  id: r.id, createdAt: r.created_at, orderKey: r.order_key || null, question: r.question, answer: r.answer,
  deal: r.deal || null, year: r.year ?? null,
});

export const fetchTaxAdvice = async (): Promise<TaxAdvice[]> => {
  const { data, error } = await supabase.from('tax_advice_log').select('*').order('created_at', { ascending: false }).limit(500);
  if (error) fail(error);
  return (data || []).map(adviceFromDb);
};

export const addTaxAdvice = async (a: Omit<TaxAdvice, 'id' | 'createdAt'>): Promise<TaxAdvice> => {
  const { data, error } = await supabase.from('tax_advice_log').insert({
    order_key: a.orderKey, question: a.question.slice(0, 4000), answer: a.answer.slice(0, 60000), deal: a.deal, year: a.year,
  }).select('*').single();
  if (error) fail(error);
  return adviceFromDb(data);
};

/** Pin an answer to an order after the fact — e.g. a what-if that has just been saved as an order. */
export const linkTaxAdvice = async (id: string, orderKey: string): Promise<void> => {
  const { error } = await supabase.from('tax_advice_log').update({ order_key: orderKey }).eq('id', id);
  if (error) fail(error);
};

export const deleteTaxAdvice = async (id: string): Promise<void> => {
  const { error } = await supabase.from('tax_advice_log').delete().eq('id', id);
  if (error) fail(error);
};

export type AdvisorEvent =
  | { t: 'text'; v: string }
  | { t: 'deal'; v: Record<string, unknown> }
  | { t: 'status'; v: string }
  | { t: 'done'; stop: string }
  | { t: 'error'; v: string };

/**
 * Ask the advisor (functions/api/tax-advisor.ts). The answer streams in: onEvent
 * is called for each piece as it arrives. Needs the signed-in admin's session —
 * the server checks it before spending anything.
 */
export const askTaxAdvisor = async (
  question: string, context: unknown, history: { role: 'user' | 'assistant'; content: string }[],
  onEvent: (e: AdvisorEvent) => void, signal?: AbortSignal,
): Promise<void> => {
  const { data: sess } = await supabase.auth.getSession();
  const jwt = sess?.session?.access_token;
  if (!jwt) { onEvent({ t: 'error', v: 'Sign in again — your session has ended.' }); return; }
  let res: Response;
  try {
    res = await fetch('/api/tax-advisor', {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ question, context, history }),
    });
  } catch (e: any) {
    if (e?.name === 'AbortError') return;
    onEvent({ t: 'error', v: "Couldn't reach the advisor — check the connection." });
    return;
  }
  if (!res.ok || !res.body) {
    let msg = `The advisor isn't available here (${res.status}).`;
    try { const j = await res.json(); if (j?.error) msg = j.error; } catch { /* not JSON — e.g. local preview has no server functions */ }
    onEvent({ t: 'error', v: msg });
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let ended = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line) as AdvisorEvent;
          if (ev.t === 'done' || ev.t === 'error') ended = true;
          onEvent(ev);
        } catch { /* a broken line — skip it */ }
      }
    }
  } catch (e: any) {
    if (e?.name === 'AbortError') return;
  }
  if (!ended) onEvent({ t: 'error', v: 'The answer was cut off — ask again.' });
};
