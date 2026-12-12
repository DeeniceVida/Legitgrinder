import { Invoice } from '../types';
import { ProductEnquiry } from '../services/enquiries';
import { collectedKES } from './invoiceMoney';
import { baseProductName } from './shopSale';

/**
 * Stop asking him what he already knows.
 *
 * Every "Order via WhatsApp" tap lands in the enquiries list and waits for him
 * to say whether it sold. But when the same person then pays — on the website,
 * or in person and he records it — the answer is already written down. Asking
 * again is noise, and three unanswered taps were sitting there for days.
 *
 * A tap is matched to a sale when the money arrived AFTER the tap, for the
 * same product, covering every option that was asked about. Customers tap more
 * than once (two taps three minutes apart, one purchase), so several enquiries
 * may point at the same sale — that is correct, it is one customer.
 */
const WINDOW_DAYS = 7;
const SKEW_MS = 10 * 60 * 1000; // clocks, and a tap logged a moment late

/** "Size: 60 x 30cm Black, Bundle: Container White" → ["60 x 30cm black", "container white"] */
export const optionsAskedAbout = (variant?: string): string[] =>
    (variant || '').split(',')
        .map(part => part.split(':').pop()?.trim().toLowerCase() || '')
        .filter(Boolean);

/** The paid sale this tap turned into, if there is one. */
export const saleForEnquiry = (e: ProductEnquiry, invoices: Invoice[]): Invoice | undefined => {
    const tapped = Date.parse(e.createdAt || '');
    if (!Number.isFinite(tapped)) return undefined;
    const product = (e.productName || '').trim().toLowerCase();
    if (!product) return undefined;
    const wanted = optionsAskedAbout(e.variant);

    return invoices
        .filter(inv => collectedKES(inv) > 0)
        .filter(inv => baseProductName(inv).toLowerCase() === product)
        .filter(inv => {
            const line = (inv.productName || '').toLowerCase();
            return wanted.every(name => line.includes(name));
        })
        .filter(inv => {
            const paid = Date.parse(inv.createdAt || inv.date || '');
            if (!Number.isFinite(paid)) return false;
            return paid >= tapped - SKEW_MS && paid <= tapped + WINDOW_DAYS * 864e5;
        })
        // The soonest sale after the tap is the one it became.
        .sort((a, b) => Date.parse(a.createdAt || a.date || '') - Date.parse(b.createdAt || b.date || ''))[0];
};

/** Open taps that have already been paid for, each with the sale it became. */
export const answeredAlready = (
    enquiries: ProductEnquiry[],
    invoices: Invoice[],
): { enquiry: ProductEnquiry; sale: Invoice }[] =>
    enquiries
        .filter(e => e.status === 'open')
        .map(e => ({ enquiry: e, sale: saleForEnquiry(e, invoices) }))
        .filter((m): m is { enquiry: ProductEnquiry; sale: Invoice } => !!m.sale);
