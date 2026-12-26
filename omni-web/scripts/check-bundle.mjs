// Run after `vite build`. Fails when what every page needs before it can start grows past the limit:
// one `import` of a screen in a shared file is enough to bring it back into everybody's first download.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const LIMIT_KB = 190;
const html = readFileSync('dist/index.html', 'utf8');
const files = [...html.matchAll(/(?:src|href)="\/app\/(assets\/[^"]+\.(?:js|css))"/g)].map((match) => match[1]);
const sizes = files.map((file) => [file, gzipSync(readFileSync(`dist/${file}`)).length / 1024]);
const total = sizes.reduce((sum, [, size]) => sum + size, 0);
for (const [file, size] of sizes) console.log(`${size.toFixed(0).padStart(5)} KB  ${file}`);
console.log(`First download: ${total.toFixed(0)} KB packed, limit ${LIMIT_KB} KB`);
if (files.length === 0 || total > LIMIT_KB) process.exit(1);
