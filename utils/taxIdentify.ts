import { TaxOrder, statusCounts } from './taxEngine';
import type { TaxTransaction } from './taxImport';

/**
 * "To identify" (paperwork change request §4).
 *
 * Some sales don't say who bought or what was bought: a website checkout by a
 * guest, a "Walk-in customer" invoice with no phone, an order with no item
 * written on it. Chasing paperwork for those is pointless until he knows what
 * they are, so they leave the paperwork count and wait in their own list.
 *
 * Money received is still income: an unidentified sale stays in every total
 * until he says it was personal money, a refund, or the same sale as another
 * order.
 *
 * Pure: scripts/verify/test-tax-identify.mjs checks it.
 */

export type IdentifyStatus = 'described' | 'linked' | 'personal' | 'refund';

export const IDENTIFY_LABEL: Record<IdentifyStatus, string> = {
  described: 'Identified',
  linked: 'Same sale as another order',
  personal: 'Personal — not business',
  refund: 'Refunded',
};

/** Names a checkout or a quick invoice puts in when nobody typed one. */
export const PLACEHOLDER_NAME = /^\s*(guest( elite)?|walk[\s-]?in( customer| client)?|customer|client|buyer|unknown|n\/?a|none|-+|\.+|\?+)\s*$/i;

/** A Paystack reference from the website checkout (M-Pesa codes he types look different). */
export const PAYSTACK_REF = /^T\d{10,}$/;

/** Bought through the website: Paystack checkout, the guest name it writes, or an eBook. */
export const isWebsiteOrder = (o: TaxOrder) =>
  PAYSTACK_REF.test(o.paymentRef || '') || /^\s*guest elite\s*$/i.test(o.clientName || '') || /^eBook:/i.test(o.description || '');

export type IdentifyReason = 'who' | 'what';

/** Why this order can't be identified yet — empty when it can. */
export const identifyReasons = (o: TaxOrder): IdentifyReason[] => {
  if (o.identifyStatus) return [];
  const out: IdentifyReason[] = [];
  const noName = !(o.clientName || '').trim() || PLACEHOLDER_NAME.test(o.clientName || '');
  if (noName && !(o.clientPhone || '').trim() && !(o.clientEmail || '').trim()) out.push('who');
  if (!(o.description || '').trim()) out.push('what');
  return out;
};

/** In the To identify list: a sale this year, not already set aside, that doesn't say who or what. */
export const needsIdentifying = (o: TaxOrder, year?: number) =>
  !o.excluded && statusCounts(o.status) && (year == null || o.date.startsWith(`${year}-`)) && identifyReasons(o).length > 0;

/** How the money came in, as far as the records say. */
export const paymentChannel = (o: TaxOrder, txns: TaxTransaction[] = []): string => {
  const line = txns.find(t => t.orderKey === o.key && t.direction === 'in');
  const CH: Record<string, string> = {
    till: 'Till', bank_kes: 'I&M KES', bank_usd: 'I&M USD', card: 'Card', mpesa_personal: 'Personal M-Pesa', cash: 'Cash',
  };
  if (line) return `${CH[line.channel] || line.channel}${line.reference ? ` · ${line.reference}` : ''}`;
  if (PAYSTACK_REF.test(o.paymentRef || '')) return `Website (Paystack) · ${o.paymentRef}`;
  if (o.paymentRef) return `Code ${o.paymentRef}`;
  return 'No payment code';
};

/** Orders his resolutions point at, e.g. "same sale as LG100031" — that order also carries this one's payment proof. */
export const linkedPaymentKeys = (orders: TaxOrder[]): Set<string> =>
  new Set(orders.filter(o => o.identifyStatus === 'linked' && o.linkedOrderKey && o.paymentRef).map(o => o.linkedOrderKey!));
