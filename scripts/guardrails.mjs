import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(process.cwd());

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'coverage',
  '.venv',
  '__pycache__',
  'playwright-report',
  'test-results',
  'chatwoot',
  'graphify-out',
  '.archify',
]);

// Forbidden terms from reference screenshots/vendor (checked outside read-only docs inputs)
const FORBIDDEN_PATTERNS = [
  { label: 'Paid Font Awesome Pro', regex: /@fortawesome\/pro-/i },
];

const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue', '.css', '.scss', '.html',
  '.rb', '.py', '.json', '.yml', '.yaml', '.sql', '.ftl', '.properties', '.md', '.sh',
]);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (IGNORED_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const rel = relative(ROOT, full).replace(/\\/g, '/');
    // Skip read-only input folders and this script itself
    if (
      rel.startsWith('docs/spec') ||
      rel.startsWith('docs/reference-screens') ||
      rel.startsWith('docs/research') ||
      rel.startsWith('docs/maps') || // reviewer-maintained maps derived from docs/spec + docs/research
      rel === 'GEMINI.md' ||
      rel === 'AGENTS.md' ||
      rel === 'README.md' ||
      rel === 'scripts/guardrails.mjs'
    ) {
      continue;
    }
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, out);
    } else if (st.isFile()) {
      const extIdx = entry.lastIndexOf('.');
      const ext = extIdx >= 0 ? entry.slice(extIdx).toLowerCase() : '';
      if (TEXT_EXTENSIONS.has(ext) && st.size < 2_000_000) {
        out.push({ full, rel });
      }
    }
  }
  return out;
}

const violations = [];

// 1. Verify chatwoot/enterprise/ does not exist
if (existsSync(join(ROOT, 'chatwoot', 'enterprise'))) {
  violations.push('chatwoot/enterprise/ directory MUST NOT exist (architecture decision A11).');
}

// 2. Scan our own code + omni_core engine for forbidden terms & enterprise references
const filesToScan = walk(ROOT);
const omniCoreDir = join(ROOT, 'chatwoot', 'engines', 'omni_core');
if (existsSync(omniCoreDir)) {
  walk(omniCoreDir, filesToScan);
}

for (const { full, rel } of filesToScan) {
  const content = readFileSync(full, 'utf8');
  for (const { label, regex } of FORBIDDEN_PATTERNS) {
    if (regex.test(content)) {
      violations.push(`${rel}: matched forbidden pattern (${label})`);
    }
  }
  if (rel.startsWith('chatwoot/engines/omni_core') && /enterprise\//i.test(content)) {
    violations.push(`${rel}: references chatwoot/enterprise/`);
  }
  if (
    (rel.startsWith('installer/') || rel.startsWith('packer/')) &&
    !rel.endsWith('README.md') &&
    (/realm-fonex-omni\.json/i.test(content) || /\bomni-e2e-dev\b/i.test(content))
  ) {
    violations.push(`${rel}: must never import dev Keycloak realm or omni-e2e-dev client`);
  }
}

// 3. Report services must read conversation metrics from the single
// ConversationMetrics definition, never from the analytics fact view
// (work order R7 A3: grep -rn "conversations_fact" .../app/services).
// Work order R8 B11: the scan covers every service of the engine, a missing
// folder is a failure (a moved folder must not silently pass), and the
// workgroup rule (latest queue entry, else the team's workgroup) may be
// written only in WorkgroupSql (and inside METRIC_SQL).
const servicesDir = join(ROOT, 'chatwoot', 'engines', 'omni_core', 'app', 'services');
if (!existsSync(servicesDir)) {
  violations.push('chatwoot/engines/omni_core/app/services: folder is missing, the metric guardrails cannot run');
} else {
  for (const { full, rel } of walk(servicesDir)) {
    const source = readFileSync(full, 'utf8');
    if (source.includes('conversations_fact')) {
      violations.push(`${rel}: references conversations_fact; use Omni::Reports::ConversationMetrics instead`);
    }
    const inReports = rel.replace(/\\/g, '/').includes('/services/omni/reports/');
    if (inReports && !/(conversation_metrics|workgroup_sql)\.rb$/.test(rel) && /JOIN\s+omni\.workgroups\s+wg_team/.test(source)) {
      violations.push(`${rel}: hand-written workgroup join; use Omni::Reports::WorkgroupSql`);
    }
  }
}

if (violations.length > 0) {
  console.error('Guardrails check FAILED:');
  for (const v of violations) console.error(' -', v);
  process.exit(1);
}

console.log(`Guardrails check PASSED (${filesToScan.length} files scanned, zero violations).`);
