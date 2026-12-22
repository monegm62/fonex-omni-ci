import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const REF_DIR = resolve(REPO_ROOT, 'docs/reference-screens');
const RAW_DIR = resolve(REPO_ROOT, 'docs/phase-2/raw');
const OUT_DIR = resolve(REPO_ROOT, 'docs/phase-2/compare');

const PAIRS = [
  {
    name: '05-supervisor-workgroups-en.png',
    title: 'Screen [05] — Supervisor Hub: Workgroups List (English LTR)',
    ref: '05-supervisor-workgroups.jpg',
    ours: '05-supervisor-workgroups-en.png',
  },
  {
    name: '05-supervisor-workgroups-ar-rtl.png',
    title: 'Screen [05] — Supervisor Hub: Workgroups List (Arabic RTL)',
    ref: '05-supervisor-workgroups.jpg',
    ours: '05-supervisor-workgroups-ar-rtl.png',
  },
  {
    name: '39-workgroup-create-wizard-en.png',
    title: 'Screen [39] — Workgroup Create/Edit 2-Step Wizard (Step 1: Group Info)',
    ref: '39-workgroup-create-wizard.jpg',
    ours: '39-workgroup-create-wizard-en.png',
  },
  {
    name: '06-setup-livechat-settings-en.png',
    title: 'Screen [06] — Livechat Settings: General, Not Ready Reasons & Conversation Labels (EN)',
    ref: '06-setup-livechat-settings.jpg',
    ours: '06-setup-livechat-settings-en.png',
  },
  {
    name: '49-livechat-settings-visibility-en.png',
    title: 'Screen [49] — Livechat Settings: Visibility & Metadata Toggles + Save Changes',
    ref: '49-livechat-settings-visibility.jpg',
    ours: '49-livechat-settings-visibility-en.png',
  },
  {
    name: '06-setup-livechat-settings-ar-rtl.png',
    title: 'Screen [06] — Livechat Settings (Arabic RTL)',
    ref: '06-setup-livechat-settings.jpg',
    ours: '06-setup-livechat-settings-ar-rtl.png',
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
            <div class="label"><span>Fonex Omni — Phase 2 Build (1536×864)</span><span>${pair.ours}</span></div>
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
