import { supabase } from '../lib/supabase';
import {
  DEFAULT_TAX_SETTINGS, TaxSettings, TaxOrderRow, TaxExpense,
} from '../utils/taxEngine';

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
  ['excluded', 'excluded'], ['notes', 'notes'],
];
const NUMERIC = new Set(['item_cost_ksh', 'passthrough_shipping_ksh', 'service_fee_ksh', 'personal_fee_ksh',
  'sale_price_ksh', 'qty', 'unit_landed_cost_ksh', 'client_charge_ksh', 'agent_charge_ksh', 'etims_amount_ksh']);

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

export const deleteTaxOrderRow = async (id: string): Promise<void> => {
  const { error } = await supabase.from('tax_orders').delete().eq('id', id);
  if (error) fail(error);
};

// --- expenses -----------------------------------------------------------------

const expenseFromDb = (r: any): TaxExpense => ({
  id: r.id, date: r.date, amountKsh: Number(r.amount_ksh) || 0, channel: r.channel, category: r.category,
  description: r.description || '', orderKey: r.order_key || null,
  hasEtimsWithMyPin: !!r.has_etims_with_my_pin, isImportWithCustomsRecord: !!r.is_import_with_customs_record,
  tag: r.tag,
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
