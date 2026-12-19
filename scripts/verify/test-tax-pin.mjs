/**
 * Owner KRA PIN (paperwork change request §5): the format check, how it is
 * shown, and that no real-looking PIN is ever written into the code.
 * Only all-zero example PINs (A000000000X) appear here. Pure — touches nothing.
 *
 * Bundle first (same bundle as the other tax tests):
 *   npx esbuild scripts/verify/tax-entry.ts --bundle --format=esm --platform=neutral \
 *     --outfile=scripts/verify/taxEngine.built.mjs
 *   node scripts/verify/test-tax-pin.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TAX_SETTINGS as S, KRA_PIN, normaliseKraPin, kraPinError, ownerPin, recordsHealth, orderFromRow,
} from './taxEngine.built.mjs';

let pass = 0, fail = 0;
const check = (what, ok, got) => {
  if (ok) { pass++; console.log('PASS ', what); }
  else { fail++; console.log('FAIL ', what, got === undefined ? '' : `→ got ${JSON.stringify(got)}`); }
};

// --- format ----------------------------------------------------------------------
check('the rule is exactly letter A/P, nine digits, letter', String(KRA_PIN) === String(/^[AP]\d{9}[A-Z]$/));
for (const p of ['A000000000X', 'P000000000Z']) check(`${p} is a valid PIN`, KRA_PIN.test(p) && kraPinError(p) === null);
for (const p of ['B000000000X', 'A00000000X', 'A0000000000X', 'A000000000', '000000000X', 'A000000000x1'])
  check(`"${p}" is refused with a message`, typeof kraPinError(p) === 'string');
check('typed in lower case with spaces and dashes, it is tidied: "a 000-000-000 x" → A000000000X',
  normaliseKraPin('a 000-000-000 x') === 'A000000000X' && kraPinError('a 000-000-000 x') === null);
check('left blank is allowed (not set yet)', kraPinError('') === null && kraPinError(null) === null);

// --- never hard-coded -------------------------------------------------------------
check('the default is blank — no PIN ships with the code', S.ownerKraPin === '' && ownerPin(S) === null);
{
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const hits = [];
  let scanned = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', 'dist', 'public'].includes(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs|cjs|js|sql|json|md)$/.test(e.name) && !/\.built\.mjs$/.test(e.name) && !/package-lock/.test(e.name)) {
        scanned++;
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/\b[AP]\d{9}[A-Z]\b/g)) if (!/^[AP]0{9}[A-Z]$/.test(m[0])) hits.push(`${path.relative(root, p)}: ${m[0].slice(0, 2)}…`);
      }
    }
  };
  for (const d of ['utils', 'components', 'services', 'pages', 'scripts', 'lib']) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
  check(`the scan really read the code (${scanned} files)`, scanned > 100, scanned);
  check('no real-looking KRA PIN anywhere in the code (only all-zero examples)', hits.length === 0, hits);
}

// --- where it is used -------------------------------------------------------------
{
  const set = { ...S, ownerKraPin: 'p000000000z' };
  check('a saved PIN is shown the way KRA writes it', ownerPin(set) === 'P000000000Z');
  check('a malformed saved PIN is never shown as if it were right', ownerPin({ ownerKraPin: 'P123' }) === null);
  const late = orderFromRow({ id: 'late', date: '2026-12-22', clientName: 'Jane', description: 'Pegboard', type: 'STOCK', status: 'paid_in_full', salePriceKsh: 5000 });
  const why = (s, id, exp = []) => recordsHealth([late], exp, [], s, 2026).find(f => f.id === id).why;
  check('eTIMS reminder names his PIN', /Issue them on eTIMS under your PIN P000000000Z/.test(why(set, 'no_etims')), why(set, 'no_etims'));
  check('…and, with no PIN set, says where to add it', /Add your KRA PIN in Settings/.test(why(S, 'no_etims')));
  check('"expenses without eTIMS + your PIN" names it too', /\(P000000000Z\)/.test(why(set, 'expense_unverified')));
  check('agent eTIMS nice-to-have names it', /\(P000000000Z\)/.test(why(set, 'agent_etims')));
  check('no PIN set: nothing pretends there is one', !/\(\w*\)/.test(why(S, 'expense_unverified')));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
