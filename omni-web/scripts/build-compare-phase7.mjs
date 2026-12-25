import { mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

/**
 * Phase 7 side-by-side compare images: reference(s) on the left, our 1536x864 build on the right.
 * Inputs: docs/reference-screens/** and docs/phase-7/raw (from e2e/phase7-compare.spec.ts with
 * CAPTURE_SCREENSHOTS=1). Output: docs/phase-7/compare/<name>.
 */
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const REF_DIR = resolve(REPO_ROOT, 'docs/reference-screens');
const RAW_DIR = resolve(REPO_ROOT, 'docs/phase-7/raw');
const OUT_DIR = resolve(REPO_ROOT, 'docs/phase-7/compare');

const NP = 'next-phases';
/** A reference picture by its number: its file name holds a real company's name. */
const refByNumber = (n) => readdirSync(REF_DIR).find((file) => file.startsWith(`${n}-`)) ?? `${n}-missing`;

const PAIRS = [
  { name: 'p7-agents-list.png', title: 'AI Agents — list', refs: [`${NP}/p7-agents-list.jpg`, '15-agentic-ai-agents.jpg'], ours: 'p7-agents-list.png' },
  { name: 'p7-agent-detail-1-identity.png', title: 'AI Agent — detail: Identity (Soul)', refs: [`${NP}/p7-agent-detail-1-identity.jpg`, refByNumber(26)], ours: 'p7-agent-detail-1-identity.png' },
  { name: 'p7-agent-detail-2-capabilities.png', title: 'AI Agent — detail: Capabilities (Skills, Knowledge Base, Tools)', refs: [`${NP}/p7-agent-detail-2-capabilities.jpg`], ours: 'p7-agent-detail-2-capabilities.png' },
  { name: 'p7-agent-detail-3-team.png', title: 'AI Agent — detail: Agent Team', refs: [`${NP}/p7-agent-detail-3-team.jpg`], ours: 'p7-agent-detail-3-team.png' },
  { name: 'p7-agent-new.png', title: 'AI Agent — new agent form', refs: ['41-agent-create-form.jpg'], ours: 'p7-agent-new.png' },
  { name: 'p7-agent-test-console-empty.png', title: 'AI Agent — Test Console (empty)', refs: [`${NP}/p7-agent-test-console.jpg`], ours: 'p7-agent-test-console-empty.png' },
  { name: 'p7-agent-test-console.png', title: 'AI Agent — Test Console (a reply)', refs: [`${NP}/p7-agent-test-console.jpg`], ours: 'p7-agent-test-console.png' },
  { name: 'p7-skills-list.png', title: 'Skills — list', refs: ['17-agentic-ai-skills.jpg'], ours: 'p7-skills-list.png' },
  { name: 'p7-skill-new.png', title: 'Skills — new skill form', refs: ['42-skill-create-form.jpg'], ours: 'p7-skill-new.png' },
  { name: 'p7-kb-list.png', title: 'Knowledge Base — sources', refs: [`${NP}/p7-kb-list.jpg`, '16-agentic-ai-knowledge-base.jpg'], ours: 'p7-kb-list.png' },
  { name: 'p7-kb-new-source-menu.png', title: 'Knowledge Base — New Source menu', refs: ['44-kb-new-source-menu.jpg'], ours: 'p7-kb-new-source-menu.png' },
  { name: 'p7-kb-source-detail-1.png', title: 'Knowledge Base — source detail', refs: [`${NP}/p7-kb-source-detail-1.jpg`], ours: 'p7-kb-source-detail-1.png' },
  { name: 'p7-kb-source-detail-2-columns.png', title: 'Knowledge Base — Smart Search columns', refs: [`${NP}/p7-kb-source-detail-2-columns.jpg`, '45-kb-source-smart-search-columns.jpg'], ours: 'p7-kb-source-detail-2-columns.png' },
  { name: 'p7-mcps-list.png', title: 'Tools — MCPs list', refs: [`${NP}/p7-mcps-list.jpg`, '18-agentic-ai-mcps.jpg'], ours: 'p7-mcps-list.png' },
  { name: 'p7-mcp-external-tools.png', title: 'Tools — external MCP server tools', refs: [`${NP}/p7-mcp-external-tools.jpg`, '27-agentic-ai-mcp-magento-tools.jpg'], ours: 'p7-mcp-external-tools.png' },
  { name: 'p7-mcp-builtin-tools.png', title: 'Tools — built-in tools', refs: [`${NP}/p7-mcp-builtin-tools.jpg`], ours: 'p7-mcp-builtin-tools.png' },
  { name: 'p7-custom-tools-list.png', title: 'Tools — Custom Tools list', refs: ['19-agentic-ai-custom-tools.jpg'], ours: 'p7-custom-tools-list.png' },
  { name: 'p7-custom-tool-new.png', title: 'Tools — Custom Tool editor (new)', refs: ['43-custom-tool-create-form.jpg'], ours: 'p7-custom-tool-new.png' },
  { name: 'p7-custom-tool-edit.png', title: 'Tools — Custom Tool editor (saved tool)', refs: ['43-custom-tool-create-form.jpg'], ours: 'p7-custom-tool-edit.png' },
  { name: 'p7-ai-channels.png', title: 'AI Channels', refs: [`${NP}/p7-ai-channels.jpg`, '20-agentic-ai-channels.jpg'], ours: 'p7-ai-channels.png' },
  // No reference screen: ours only.
  { name: 'p7-llm-settings.png', title: 'Account Settings — AI provider', refs: [], ours: 'p7-llm-settings.png' },
  { name: 'p7-livechat-ai-privacy.png', title: 'Livechat settings — AI & PRIVACY group', refs: ['49-livechat-settings-visibility.jpg'], ours: 'p7-livechat-ai-privacy.png' },
];

function toDataUri(filePath, mime) {
  return `data:${mime};base64,${readFileSync(filePath).toString('base64')}`;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 640 } });

  for (const pair of PAIRS) {
    const refPaths = pair.refs.map((ref) => resolve(REF_DIR, ref));
    const oursPath = resolve(RAW_DIR, pair.ours);
    const missing = [...refPaths, oursPath].filter((p) => !existsSync(p));
    if (missing.length) {
      console.error(`Missing input for ${pair.name}: ${missing.join(', ')}`);
      process.exit(1);
    }
    const refPanels = pair.refs
      .map(
        (ref, i) => `
          <div class="panel">
            <div class="label ref"><span>Reference (${ref})</span><span>Input Spec</span></div>
            <img src="${toDataUri(refPaths[i], 'image/jpeg')}" />
          </div>`
      )
      .join('');

    await page.setContent(`
      <!doctype html>
      <html>
      <head>
        <style>
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body { font-family: Inter, system-ui, sans-serif; background: #0F172A; color: #F8FAFC; padding: 20px; }
          h1 { font-size: 18px; font-weight: 600; margin-bottom: 14px; color: #E2E8F0; }
          .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
          .col { display: flex; flex-direction: column; gap: 16px; }
          .panel { background: #1E293B; border: 1px solid #334155; border-radius: 10px; overflow: hidden; }
          .label { padding: 8px 14px; font-size: 13px; font-weight: 600; background: #0B464B; color: #FFFFFF; display: flex; justify-content: space-between; }
          .label.ref { background: #334155; }
          img { display: block; width: 100%; height: auto; background: #FFFFFF; }
        </style>
      </head>
      <body>
        <h1>Phase 7 — ${pair.title} (English LTR)</h1>
        <div class="grid">
          <div class="col">${refPanels}</div>
          <div class="col">
            <div class="panel">
              <div class="label"><span>Fonex Omni — Phase 7 Build (1536×864)</span><span>${pair.ours}</span></div>
              <img src="${toDataUri(oursPath, 'image/png')}" />
            </div>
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
