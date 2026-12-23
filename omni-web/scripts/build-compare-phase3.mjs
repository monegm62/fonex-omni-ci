import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const REF_DIR = resolve(REPO_ROOT, 'docs/reference-screens');
const RAW_DIR = resolve(REPO_ROOT, 'docs/phase-3/raw');
const OUT_DIR = resolve(REPO_ROOT, 'docs/phase-3/compare');

const PAIRS = [
  {
    name: '04-service-desk-unified-inbox-en.png',
    title: 'Screen [04] — Unified Inbox Empty State (English LTR)',
    ref: '04-service-desk-unified-inbox.jpg',
    ours: '04-service-desk-unified-inbox-en.png',
  },
  {
    name: '04-service-desk-unified-inbox-ar-rtl.png',
    title: 'Screen [04] — Unified Inbox Empty State (Arabic RTL)',
    ref: '04-service-desk-unified-inbox.jpg',
    ours: '04-service-desk-unified-inbox-ar-rtl.png',
  },
  {
    name: '52-inbox-conversation-view-en.png',
    title: 'Screen [52] — Unified Inbox 3-Pane Conversation View (English LTR)',
    ref: '52-inbox-conversation-view-readonly.jpg',
    ours: '52-inbox-conversation-view-en.png',
  },
  {
    name: '52-inbox-conversation-view-ar-rtl.png',
    title: 'Screen [52] — Unified Inbox 3-Pane Conversation View (Arabic RTL)',
    ref: '52-inbox-conversation-view-readonly.jpg',
    ours: '52-inbox-conversation-view-ar-rtl.png',
  },
  {
    name: '53-inbox-more-actions-menu-en.png',
    title: 'Screen [53] — Unified Inbox More Actions Menu & Whisper Tab (EN)',
    ref: '53-inbox-more-actions-menu.jpg',
    ours: '53-inbox-more-actions-menu-en.png',
  },
  {
    name: '54-inbox-resolve-dropdown-en.png',
    title: 'Screen [54] — Unified Inbox Resolve & Create Ticket Split Menu (EN)',
    ref: '54-inbox-resolve-dropdown.jpg',
    ours: '54-inbox-resolve-dropdown-en.png',
  },
  {
    name: '55-inbox-panel-sessions-en.png',
    title: 'Screen [55] — Customer 360 Panel: Sessions Tab (EN)',
    ref: '55-inbox-panel-sessions.jpg',
    ours: '55-inbox-panel-sessions-en.png',
  },
  {
    name: '56-inbox-panel-attachments-en.png',
    title: 'Screen [56] — Customer 360 Panel: Attachments Tab (EN)',
    ref: '56-inbox-panel-attachments.jpg',
    ours: '56-inbox-panel-attachments-en.png',
  },
  {
    name: '57-inbox-panel-tickets-en.png',
    title: 'Screen [57] — Customer 360 Panel: Tickets Tab (EN)',
    ref: '57-inbox-panel-tickets.jpg',
    ours: '57-inbox-panel-tickets-en.png',
  },
  {
    name: '58-inbox-customer360-collapsed-en.png',
    title: 'Screen [58] — Customer 360 Panel Collapsed Rail (EN)',
    ref: '58-inbox-customer360-collapsed.jpg',
    ours: '58-inbox-customer360-collapsed-en.png',
  },
  {
    name: '40-ticket-create-form-en.png',
    title: 'Screen [40] — Create Ticket Modal (Standalone & Resolve+Ticket)',
    ref: '40-ticket-create-form.jpg',
    ours: '40-ticket-create-form-en.png',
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
            <div class="label"><span>Fonex Omni — Phase 3 Build (1536×864)</span><span>${pair.ours}</span></div>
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
