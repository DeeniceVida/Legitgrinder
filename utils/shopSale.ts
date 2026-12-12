import { Availability, Invoice, Product } from '../types';

/**
 * Telling a sale off the shelf from an import order.
 *
 * The two are different businesses wearing the same invoice. An import is a
 * job that runs for weeks — buying price, freight, clearing, a tracking
 * pipeline, and a service fee that is the only part he keeps. A shop sale is
 * done the moment the money changes hands, and the whole margin is his.
 *
 * Mixing them under "Orders" made two pegboards look like two import jobs in
 * progress, each wanting a status, a tracking number and a review request.
 * They are not; they are already finished.
 *
 * The mark is the delivery note written by `recordShopSale`. Matched loosely,
 * so a note he adds afterwards does not drop the sale out of its own tab.
 */
export const SHOP_SALE_NOTE = 'Sold off the shelf — paid outside the website.';

const MARK = /sold off the shelf/i;

/**
 * The product part of an invoice line. Every path writes "Product — options":
 * checkout, the enquiry answer, and recordShopSale all join with an em dash.
 */
export const baseProductName = (inv: Invoice): string =>
    (inv.productName || '').split('—')[0].trim();

/**
 * Bought off the shelf THROUGH the website.
 *
 * Checkout writes no delivery note, so that mark alone missed every online
 * purchase of a stocked item — the pegboard somebody paid for on 12 Dec sat
 * under Order Control as though it were an import job waiting on a container.
 *
 * The honest test is what was bought: if it is one of the handful of products
 * he actually keeps in stock, the sale came off his shelf. An import job is a
 * one-off he invoices by hand, and its product is either not in the catalogue
 * or marked "Import on Order".
 */
export const isStockedProductSale = (inv: Invoice, products: Product[]): boolean => {
    const base = baseProductName(inv).toLowerCase();
    if (!base) return false;
    // Guarded because `list.filter(isShopSale)` hands the ARRAY INDEX in as the
    // second argument. Without this that reads as a catalogue and throws.
    if (!Array.isArray(products)) return false;
    return products.some(p =>
        p.availability === Availability.LOCAL && (p.name || '').trim().toLowerCase() === base);
};

/**
 * Pass the catalogue in wherever it is to hand. Without it only the written
 * note counts, which is how this behaved before and is never wrong — just
 * incomplete.
 */
export const isShopSale = (inv: Invoice, products: Product[] = []): boolean =>
    MARK.test(inv.deliveryNote || '') || isStockedProductSale(inv, products);

/** Everything that is not a shop sale: the import jobs Order Control is for. */
export const isImportOrder = (inv: Invoice, products: Product[] = []): boolean =>
    !isShopSale(inv, products);

export const shopSalesOf = (list: Invoice[], products: Product[] = []): Invoice[] =>
    list.filter(inv => isShopSale(inv, products));
