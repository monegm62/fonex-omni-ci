// The licence texts of what is packed into the pages: packing throws them away, and MIT and ISC ask us to keep them.
//   node scripts/licences.mjs <file to write>
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const packages = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages;
const parts = [];
for (const [path, info] of Object.entries(packages).sort()) {
  if (!path || info.dev || info.devOptional || !existsSync(path)) continue;
  const file = readdirSync(path).find((name) => /^(licen[cs]e|copying)/i.test(name));
  const text = file ? readFileSync(`${path}/${file}`, 'utf8').trim() : `(no file; the package says: ${info.license})`;
  parts.push(`${path.split('node_modules/').pop()} ${info.version} (${info.license})\n\n${text}`);
}
if (parts.length === 0) throw new Error('no packages: run npm ci first');
writeFileSync(process.argv[2], `${parts.join(`\n\n${'-'.repeat(80)}\n\n`)}\n`);
console.log(`${parts.length} licences`);
