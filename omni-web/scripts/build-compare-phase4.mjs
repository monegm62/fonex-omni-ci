import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const REF_DIR = resolve(REPO_ROOT, 'docs/reference-screens');
const RAW_DIR = resolve(REPO_ROOT, 'docs/phase-4/raw');
const OUT_DIR = resolve(REPO_ROOT, 'docs/phase-4/compare');

const PAIRS = [
  {
    name: '01-realtime-monitor-workgroups-en.png',
    title: 'Screen [01] — Realtime Monitor: Workgroups Tab (English LTR)',
    ref: '01-supervisor-realtime-monitor-workgroups.jpg',
    ours: '01-realtime-monitor-workgroups-en.png',
  },
  {
    name: '01-realtime-monitor-workgroups-ar-rtl.png',
    title: 'Screen [01] — Realtime Monitor: Workgroups Tab (Arabic RTL)',
    ref: '01-supervisor-realtime-monitor-workgroups.jpg',
    ours: '01-realtime-monitor-workgroups-ar-rtl.png',
  },
  {
    name: '02-realtime-monitor-members-en.png',
    title: 'Screen [02] — Realtime Monitor: Members Tab (English LTR)',
    ref: '02-supervisor-realtime-monitor-members.jpg',
    ours: '02-realtime-monitor-members-en.png',
  },
  {
    name: '02-realtime-monitor-members-ar-rtl.png',
    title: 'Screen [02] — Realtime Monitor: Members Tab (Arabic RTL)',
    ref: '02-supervisor-realtime-monitor-members.jpg',
    ours: '02-realtime-monitor-members-ar-rtl.png',
  },
  {
    name: '37-realtime-monitor-interactions-en.png',
    title: 'Screen [37] — Realtime Monitor: Interactions Tab (English LTR)',
    ref: '37-supervisor-monitor-interactions.jpg',
    ours: '37-realtime-monitor-interactions-en.png',
  },
  {
    name: '37-realtime-monitor-interactions-ar-rtl.png',
    title: 'Screen [37] — Realtime Monitor: Interactions Tab (Arabic RTL)',
    ref: '37-supervisor-monitor-interactions.jpg',
    ours: '37-realtime-monitor-interactions-ar-rtl.png',
  },
];

function toDataUri(filePath, mime) {
  const buf = readFileSync(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 640 } });

  for (const pair of PAIRS) {
    const refPath = resolve(REF_DIR, pair.ref);
    const oursPath = resolve(RAW_DIR, pair.ours);
    if (!existsSync(refPath) || !existsSync(oursPath)) {
      console.error(`Missing input for ${pair.name}: ref=${existsSync(refPath)} ours=${existsSync(oursPath)}`);
      process.exit(1);
    }

    const refUri = toDataUri(refPath, 'image/jpeg');
    const oursUri = toDataUri(oursPath, 'image/png');

    await page.setContent(`
      <!doctype html>
      <html>
      <head>
        <style>
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body { font-family: Inter, system-ui, sans-serif; background: #0F172A; color: #F8FAFC; padding: 20px; }
          h1 { font-size: 18px; font-weight: 600; margin-bottom: 14px; color: #E2E8F0; }
          .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
          .panel { background: #1E293B; border: 1px solid #334155; border-radius: 10px; overflow: hidden; }
          .label { padding: 8px 14px; font-size: 13px; font-weight: 600; background: #0B464B; color: #FFFFFF; display: flex; justify-content: space-between; }
          .label.ref { background: #334155; }
          img { display: block; width: 100%; height: auto; background: #FFFFFF; }
        </style>
      </head>
      <body>
        <h1>${pair.title}</h1>
        <div class="grid">
          <div class="panel">
            <div class="label ref"><span>Reference (${pair.ref})</span><span>Input Spec</span></div>
            <img src="${refUri}" />
          </div>
          <div class="panel">
            <div class="label"><span>Fonex Omni — Phase 4 Build (1536×864)</span><span>${pair.ours}</span></div>
            <img src="${oursUri}" />
          </div>
        </div>
      </body>
      </html>
    `);

    const outPath = resolve(OUT_DIR, pair.name);
    await page.screenshot({ path: outPath, fullPage: true });
    console.log(`Generated ${outPath}`);
  }

  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
