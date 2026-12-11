import { Product } from '../types';

/**
 * Taking sold pieces off the shelf.
 *
 * One definition, because there are now two doors into it: answering a
 * WhatsApp enquiry, and recording a sale that never had an enquiry at all —
 * someone who simply walked up and bought something. If those two ever
 * disagreed, the shop would start offering stock that had already gone.
 *
 * Options are addressed by POSITION, not by name. The catalogue really does
 * contain two options spelled exactly alike (two "Kitchen Rack (90 x 30cm)
 * White" rows, 4 in stock each), and matching on the name took a piece off
 * BOTH of them — two boards gone for one sale. A position can only ever be
 * one option.
 */

/**
 * The options an enquiry label refers to, as positions.
 *
 * Labels look like "Size: 60 x 30cm Black, Bundle: Container Black" — the part
 * after each colon is the option's own name. Where two options share a name,
 * the first unclaimed one wins, so one named option is one piece.
 */
export const optionIndexesFromLabel = (product: Product, label?: string): number[] => {
  if (!label) return [];
  const wanted = label
    .split(',')
    .map(part => part.split(':').pop()?.trim().toLowerCase() || '')
    .filter(Boolean);

  const taken = new Set<number>();
  const found: number[] = [];
  for (const want of wanted) {
    const at = (product.variations || []).findIndex(
      (v, i) => !taken.has(i) && (v.name || '').trim().toLowerCase() === want);
    if (at >= 0) { taken.add(at); found.push(at); }
  }
  return found;
};

/**
 * What the product should look like once `qty` has been sold.
 *
 * The product's own count always comes down. An option's count comes down only
 * where one is kept: most options are untracked, and treating "no number" as
 * zero would empty the shop overnight. Nothing goes below zero — an
 * over-deduction is a bookkeeping slip, not a reason to show negative stock.
 */
export const deductionPatch = (
  product: Product,
  optionIndexes: number[],
  qty: number,
): Partial<Product> => {
  const n = Math.max(1, Math.round(qty) || 1);
  const patch: Partial<Product> = {
    stockCount: Math.max((product.stockCount || 0) - n, 0),
  };

  const hit = new Set(optionIndexes);
  if (hit.size > 0 && product.variations?.length) {
    patch.variations = product.variations.map((v, i) =>
      hit.has(i) && typeof v.stockCount === 'number'
        ? { ...v, stockCount: Math.max(v.stockCount - n, 0) }
        : v);
  }
  return patch;
};

/** How the sale reads on the invoice: the product, then what was chosen. */
export const saleLabel = (product: Product, optionIndexes: number[]): string => {
  const names = optionIndexes
    .map(i => (product.variations || [])[i]?.name?.trim())
    .filter(Boolean);
  return names.length ? `${product.name} — ${names.join(', ')}` : product.name;
};
