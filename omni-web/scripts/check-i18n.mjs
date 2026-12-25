import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const localesDir = resolve(__dirname, '../src/locales');

function flatten(obj, prefix = '') {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flatten(v, key));
    } else {
      out[key] = v;
    }
  }
  return out;
}

const en = flatten(JSON.parse(readFileSync(resolve(localesDir, 'en.json'), 'utf8')));
const ar = flatten(JSON.parse(readFileSync(resolve(localesDir, 'ar.json'), 'utf8')));

const enKeys = new Set(Object.keys(en));
const arKeys = new Set(Object.keys(ar));

const missingInAr = [...enKeys].filter((k) => !arKeys.has(k));
const missingInEn = [...arKeys].filter((k) => !enKeys.has(k));
const emptyInEn = [...enKeys].filter((k) => typeof en[k] !== 'string' || en[k].trim() === '');
const emptyInAr = [...arKeys].filter((k) => typeof ar[k] !== 'string' || ar[k].trim() === '');

// Variables are written {name}. With {{name}} the user reads the braces instead of the value.
// "One" and "two" may be a word with no number in Arabic.
const variables = (text) => [...new Set(String(text).match(/{\w+}/g) ?? [])].sort().join();
const badVariables = [...enKeys].filter(
  (k) =>
    arKeys.has(k) &&
    (`${en[k]}${ar[k]}`.includes('{{') || (!/_(zero|one|two)$/.test(k) && variables(en[k]) !== variables(ar[k])))
);
if (badVariables.length) {
  console.error('Variables written {{like this}}, or not the same in both languages:', badVariables);
  process.exit(1);
}

if (missingInAr.length || missingInEn.length || emptyInEn.length || emptyInAr.length) {
  console.error('i18n parity check FAILED:');
  if (missingInAr.length) console.error('Missing in ar.json:', missingInAr);
  if (missingInEn.length) console.error('Missing in en.json:', missingInEn);
  if (emptyInEn.length) console.error('Empty in en.json:', emptyInEn);
  if (emptyInAr.length) console.error('Empty in ar.json:', emptyInAr);
  process.exit(1);
}

console.log(`i18n parity check OK (${enKeys.size} keys matched between en.json and ar.json).`);
