import { Invoice } from '../types';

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

export const isShopSale = (inv: Invoice): boolean => MARK.test(inv.deliveryNote || '');

/** Everything that is not a shop sale: the import jobs Order Control is for. */
export const isImportOrder = (inv: Invoice): boolean => !isShopSale(inv);

export const shopSalesOf = (list: Invoice[]): Invoice[] => list.filter(isShopSale);
