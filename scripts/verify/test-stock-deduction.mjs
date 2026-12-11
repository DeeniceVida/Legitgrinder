/**
 * Taking sold pieces off the shelf.
 *
 * Built around the real pegboard, duplicate option names and all, because the
 * duplicate is exactly what the old name-matching got wrong.
 *
 * Bundle first:
 *   npx esbuild utils/stockDeduction.ts --format=esm --platform=neutral \
 *     --outfile=scripts/verify/stockDeduction.built.mjs
 */
import { optionIndexesFromLabel, deductionPatch, saleLabel } from './stockDeduction.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what); }
};

/** The live pegboard, trimmed — including the two identically named racks. */
const pegboard = {
  id: 'p1',
  name: 'Pegboard - Desk Organizer',
  stockCount: 29,
  variations: [
    { name: '90 x 30cm Black ', type: 'Size', priceKES: 7000 },                    // 0 · untracked
    { name: '60 x 30cm Black', type: 'Size', priceKES: 4950, stockCount: 2 },      // 1
    { name: 'Kitchen Rack (90 x 30cm) White', type: 'Size', priceKES: 8900, stockCount: 4 }, // 2
    { name: 'Kitchen Rack (90 x 30cm) White', type: 'Size', priceKES: 8900, stockCount: 4 }, // 3 · same name
    { name: 'Container Black', type: 'Bundle', priceKES: 650, stockCount: 4 },     // 4
  ],
};
const at = (patch, i) => patch.variations[i].stockCount;

// --- reading an enquiry's label ---------------------------------------------
check('finds the size',
  JSON.stringify(optionIndexesFromLabel(pegboard, 'Size: 60 x 30cm Black')) === '[1]');
check('finds a size and its accessory',
  JSON.stringify(optionIndexesFromLabel(pegboard, 'Size: 60 x 30cm Black, Bundle: Container Black')) === '[1,4]');
check('a trailing space in the catalogue does not hide an option',
  JSON.stringify(optionIndexesFromLabel(pegboard, 'Size: 90 x 30cm Black')) === '[0]');
check('no label means no options', optionIndexesFromLabel(pegboard, undefined).length === 0);
check('an option that no longer exists is skipped',
  optionIndexesFromLabel(pegboard, 'Size: 200 x 90cm Gold').length === 0);

// THE BUG THIS EXISTS FOR: two options share a name, and one sale must take
// one piece, not one from each.
const dupe = optionIndexesFromLabel(pegboard, 'Size: Kitchen Rack (90 x 30cm) White');
check('a duplicated option name resolves to exactly one option', dupe.length === 1);
check('and it is the first of them', dupe[0] === 2);
const dupePatch = deductionPatch(pegboard, dupe, 1);
check('the twin is left alone', at(dupePatch, 2) === 3 && at(dupePatch, 3) === 4);

// --- what comes off ---------------------------------------------------------
const one = deductionPatch(pegboard, [1], 1);
check('the product count comes down', one.stockCount === 28);
check('the chosen option comes down', at(one, 1) === 1);
check('other options are untouched', at(one, 2) === 4 && at(one, 4) === 4);

const two = deductionPatch(pegboard, [1, 4], 1);
check('board and container both come off', at(two, 1) === 1 && at(two, 4) === 3);

const three = deductionPatch(pegboard, [4], 3);
check('quantity is respected', three.stockCount === 26 && at(three, 4) === 1);

check('an untracked option stays untracked',
  deductionPatch(pegboard, [0], 1).variations[0].stockCount === undefined);

// --- the floors -------------------------------------------------------------
const over = deductionPatch(pegboard, [1], 99);
check('an option never goes negative', at(over, 1) === 0);
check('the product never goes negative', over.stockCount === 0);
check('zero quantity still counts as one piece', deductionPatch(pegboard, [1], 0).stockCount === 28);

check('no options chosen leaves the option list alone',
  deductionPatch(pegboard, [], 1).variations === undefined);

// --- how it reads on the invoice --------------------------------------------
check('label carries the chosen options',
  saleLabel(pegboard, [1, 4]) === 'Pegboard - Desk Organizer — 60 x 30cm Black, Container Black');
check('label is just the product when nothing was chosen',
  saleLabel(pegboard, []) === 'Pegboard - Desk Organizer');

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
