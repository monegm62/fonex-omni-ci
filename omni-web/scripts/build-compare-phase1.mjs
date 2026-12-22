import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const REF_DIR = resolve(REPO_ROOT, 'docs/reference-screens');
const RAW_DIR = resolve(REPO_ROOT, 'docs/phase-1/raw');
const OUT_DIR = resolve(REPO_ROOT, 'docs/phase-1/compare');

const PAIRS = [
  {
    name: '13-setup-channels-en.png',
    title: 'Screen [13] — Setup: Channels List (English LTR)',
    ref: '13-setup-channels.jpg',
    ours: '13-setup-channels-en.png',
  },
  {
    name: '13-setup-channels-ar-rtl.png',
    title: 'Screen [13] — Setup: Channels List (Arabic RTL)',
    ref: '13-setup-channels.jpg',
    ours: '13-setup-channels-ar-rtl.png',
  },
  {
    name: '47-channel-connect-type-menu-en.png',
    title: 'Screen [47] — Connect New Channel Dropdown (License Limits)',
    ref: '47-channel-connect-type-menu.jpg',
    ours: '47-channel-connect-type-menu-en.png',
  },
  {
    name: '34-channel-webchat-overview-en.png',
    title: 'Screen [34] — Edit Webchat: Overview (Name, Unique Tag, Banner)',
    ref: '34-channel-webchat-overview.jpg',
    ours: '34-channel-webchat-overview-en.png',
  },
  {
    name: '35-channel-webchat-settings-en.png',
    title: 'Screen [35] — Edit Webchat: 5-Section Settings + Live Shadow DOM Preview',
    ref: '35-channel-webchat-settings.jpg',
    ours: '35-channel-webchat-settings-en.png',
  },
  {
    name: '50-website-widget-bubble-en.png',
    title: 'Screen [50] — Embeddable Webchat Widget Launcher Bubble on Host Site',
    ref: '50-website-2b-widget-bubble.jpg',
    ours: '50-website-widget-bubble-en.png',
  },
  {
    name: '51-website-widget-open-en.png',
    title: 'Screen [51] — Embeddable Webchat Widget Open Conversation Panel',
    ref: '51-website-2b-widget-open.jpg',
    ours: '51-website-widget-open-en.png',
  },
  {
    name: '24-setup-language-en.png',
    title: 'Screen [24] — Setup: Language Settings & Automated Replies Editor',
    ref: '24-setup-language.jpg',
    ours: '24-setup-language-en.png',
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
            <div class="label"><span>Fonex Omni — Phase 1 Build (1536×864)</span><span>${pair.ours}</span></div>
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
