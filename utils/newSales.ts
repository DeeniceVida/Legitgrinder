import { Invoice } from '../types';
import { collectedKES } from './invoiceMoney';

/**
 * Paystack writes its own references as a T followed by a long run of digits:
 * T482600056960784. Everything ELSE sitting in that column is an M-Pesa code
 * he has pasted in by hand while invoicing somebody himself — 73 of the 78
 * references on file in December 2026, shapes like UKH7K2G9IO or
 * 000FTIM26348D408. Those are his own work and must never alert him.
 *
 * If a genuine website sale ever arrives with a reference of another shape it
 * will be missed, which is the safer way round: a missed alert is a sale he
 * finds in Sold Stock, while a false one trains him to ignore the banner.
 * Widen this if Paystack changes what it issues.
 */
const PAYSTACK_OWN_REF = /^T\d{10,}$/i;

export const paidOnline = (inv: Invoice): boolean =>
    PAYSTACK_OWN_REF.test((inv.paystackReference || '').trim());

/**
 * A sale that arrived on its own: the customer paid through the website
 * without anybody telling him. The only kind worth interrupting him for.
 */
export const isSelfServeSale = (inv: Invoice): boolean =>
    paidOnline(inv) && collectedKES(inv) > 0;

/** Milliseconds for an invoice, or null when there is no usable date. */
export const saleTime = (inv: Invoice): number | null => {
    const raw = inv.createdAt || inv.date || inv.lastUpdate;
    const at = raw ? Date.parse(raw) : NaN;
    return Number.isFinite(at) ? at : null;
};

/** Newest first. Everything he has not yet marked as seen. */
export const unseenSales = (invoices: Invoice[], seenAt?: string | null): Invoice[] => {
    const since = seenAt ? Date.parse(seenAt) : NaN;
    const floor = Number.isFinite(since) ? since : 0;
    return invoices
        .filter(isSelfServeSale)
        .filter(inv => {
            const at = saleTime(inv);
            return at !== null && at > floor;
        })
        .sort((a, b) => (saleTime(b) || 0) - (saleTime(a) || 0));
};

/** "Today at 3:34pm", "Yesterday at 9:02am", "Tue 9 Dec at 4:15pm". */
export const whenItSold = (inv: Invoice, now: Date = new Date()): string => {
    const at = saleTime(inv);
    if (at === null) return 'date unknown';
    const d = new Date(at);
    const clock = d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true })
        .replace(/\s/g, '').toLowerCase();
    const day = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
    const yesterday = new Date(now.getTime() - 864e5);
    if (day(d) === day(now)) return `today at ${clock}`;
    if (day(d) === day(yesterday)) return `yesterday at ${clock}`;
    return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} at ${clock}`;
};

/** Paid in full, or only part of it? He needs to know which. */
export const paidInFull = (inv: Invoice): boolean => {
    const asked = inv.totalKES || 0;
    return asked <= 0 ? true : collectedKES(inv) >= asked - 1;
};

/** What the browser tab should say, so it reaches him from another window. */
export const tabTitle = (count: number, base = 'LegitGrinder Admin'): string =>
    count > 0 ? `(${count}) ${count === 1 ? 'SALE' : 'SALES'} — ${base}` : base;
