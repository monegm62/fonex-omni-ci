// @vitest-environment node
/**
 * Work order R8 — pure / structural checks of the reports module:
 * G2, G3, F2, F5, F6, F8, F15 helpers and the F17 structure parity
 * between docs/reference-screens/reports-structure/*.md and
 * REPORT_STRUCTURE.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import en from '@/locales/en.json';
import ar from '@/locales/ar.json';
import {
  REPORT_STRUCTURE,
  type ReportDashboardKey,
} from '@/modules/reports/components/reportStructure';
import {
  CHART_LABEL_DARK,
  CHART_LABEL_LIGHT,
  REPORT_CHART_COLORS,
  chartYDomain,
  contrastRatio,
  formatPercentValue,
  readableLabelColor,
  roundPercent,
  summarizeChart,
  toStackedPercentPoints,
  withLinearTrend,
} from '@/modules/reports/components/reportChart';
import {
  CONVERSATION_SERIES,
  METRICS_SERIES,
  breakdownPoints,
  formatCount,
  formatPct,
  labelsByPlatformPoints,
  metricsPoints,
  platformName,
} from '@/modules/reports/components/reportFormat';
import { CSV_BOM, cardRowsToCsv, csvCell } from '@/modules/reports/components/cardExport';
import {
  dateError,
  dateErrorKey,
  dateRangeError,
  isValidIsoDate,
} from '@/modules/reports/components/reportDates';
import {
  decodeFilterList,
  encodeFilterList,
  isAgentFilterHidden,
  listParam,
} from '@/modules/reports/components/reportFilterValues';
import { durationScalar } from '@/modules/reports/formatDuration';

const here = dirname(fileURLToPath(import.meta.url));
const componentsDir = resolve(here, '../src/modules/reports/components');
const structureDocsDir = resolve(here, '../../docs/reference-screens/reports-structure');

describe('R8 G2/G3 — chart points are typed and component files export only components', () => {
  it('builds Labels-by-Platform points that each carry a label (G2)', () => {
    const points = labelsByPlatformPoints(
      [
        { title: 'vip_order', platform: 'Channel::WebWidget', conversations_count: 15 },
        { title: 'vip_order', platform: 'Channel::Email', conversations_count: 4 },
        { title: 'refund', platform: 'Channel::Email', conversations_count: 2 },
      ],
      ['WebWidget', 'Email'],
      ['vip_order', 'refund']
    );
    expect(points).toEqual([
      { label: 'vip_order', WebWidget: 15, Email: 4 },
      { label: 'refund', WebWidget: 0, Email: 2 },
    ]);
    for (const point of points) expect(typeof point.label).toBe('string');
  });

  it('keeps every non-component export of the card files in plain .ts modules (G3)', () => {
    for (const file of ['ReportChartCard.tsx', 'ReportStructureCards.tsx']) {
      const source = readFileSync(join(componentsDir, file), 'utf8');
      const valueExports = [...source.matchAll(/^export (?:const|function|let|class) (\w+)/gm)].map(
        (match) => match[1]
      );
      expect(valueExports.length).toBeGreaterThan(0);
      // A React component name starts with an upper-case letter and is not ALL_CAPS.
      for (const name of valueExports) expect(name).toMatch(/^[A-Z][a-z]/);
    }
    // The helpers the views use now come from the .ts modules.
    expect(REPORT_CHART_COLORS.length).toBeGreaterThan(0);
    expect(CONVERSATION_SERIES.map((s) => s.key)).toEqual(['total', 'routed', 'resolved']);
    expect(METRICS_SERIES).toHaveLength(4);
    expect(formatCount(1200)).toBe((1200).toLocaleString());
    expect(formatCount(null)).toBeNull();
    expect(formatPct(92.5)).toBe('92.5%');
    expect(platformName('Channel::WebWidget')).toBe('WebWidget');
    expect(breakdownPoints([{ name: 'Channel::Api', total: 3, resolved: 1 }], true)).toEqual([
      { label: 'Api', total: 3, routed: 0, resolved: 1, abandoned: 0 },
    ]);
    expect(metricsPoints([{ hour: 9, avg_first_response_sec: 60 }])[0]).toMatchObject({
      label: '09:00',
      frtMin: 1,
    });
  });
});

describe('R8 F2 — client CSV is safe to open in a spreadsheet', () => {
  it('neutralises formula cells, quotes CR/LF and prepends a UTF-8 BOM', () => {
    expect(csvCell('=HYPERLINK("http://example.test","x")')).toBe(
      `"'=HYPERLINK(""http://example.test"",""x"")"`
    );
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell('\tcmd')).toBe("'\tcmd");
    expect(csvCell('\rcmd')).toBe(`"'\rcmd"`);
    expect(csvCell('line\rbreak')).toBe('"line\rbreak"');
    expect(csvCell('a,b')).toBe('"a,b"');
    // Real numbers stay numbers (a negative count is not a formula).
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(undefined)).toBe('');

    const csv = cardRowsToCsv([
      { note: '=HYPERLINK("http://example.test","x")', value: 3 },
      { note: 'مَرْحَبًا أريد الفَاتُورَة', value: 4 },
    ]);
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe('note,value');
    expect(lines[1]).toBe(`"'=HYPERLINK(""http://example.test"",""x"")",3`);
    expect(lines[2]).toBe('مَرْحَبًا أريد الفَاتُورَة,4');
    // No cell of the file starts with a formula trigger.
    for (const line of lines.slice(1)) expect(line).not.toMatch(/^[=+\-@]/);
  });
});

describe('R8 F5/F15 — chart helpers', () => {
  it('fixes the y-axis of percent charts to 0-100 so the Goal line is always inside (F5)', () => {
    expect(chartYDomain({ percentScale: true })).toEqual([0, 100]);
    expect(chartYDomain({ stacked100: true })).toEqual([0, 100]);
    expect(chartYDomain({})).toBeUndefined();
  });

  it('picks a data-label colour with contrast >= 4.5:1 on every fill (F15)', () => {
    const fills = [...REPORT_CHART_COLORS, '#1AB296', '#DC2626', '#F59E0B', '#E0F2F5'];
    for (const fill of fills) {
      const text = readableLabelColor(fill);
      expect([CHART_LABEL_DARK, CHART_LABEL_LIGHT]).toContain(text);
      expect(contrastRatio(fill, text)).toBeGreaterThanOrEqual(4.5);
    }
    // Light fills get dark text; white on the CSAT green failed at ~2.6:1.
    expect(readableLabelColor('#1AB296')).toBe(CHART_LABEL_DARK);
    expect(contrastRatio('#1AB296', '#FFFFFF')).toBeLessThan(4.5);
    expect(readableLabelColor('#F59E0B')).toBe(CHART_LABEL_DARK);
    expect(readableLabelColor('#0C646E')).toBe(CHART_LABEL_LIGHT);
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrastRatio('#fff', '#FFFFFF')).toBeCloseTo(1, 5);
  });

  it('rounds percent tooltips to one decimal (F15)', () => {
    expect(roundPercent(92.3333)).toBe(92.3);
    expect(formatPercentValue(92.3333)).toBe('92.3%');
    expect(formatPercentValue('66.666')).toBe('66.7%');
    expect(formatPercentValue(100)).toBe('100%');
    expect(formatPercentValue('n/a')).toBe('n/a');
    expect(formatPercentValue(null)).toBe('');
  });

  it('computes 100% stacks and the linear trend', () => {
    const series = [{ key: 'csats' }, { key: 'dsats' }];
    expect(toStackedPercentPoints([{ label: 'A', csats: 3, dsats: 1 }], series)[0]).toMatchObject({
      csatsPct: 75,
      dsatsPct: 25,
    });
    expect(toStackedPercentPoints([{ label: 'B', csats: 0, dsats: 0 }], series)[0]).toMatchObject({
      csatsPct: 0,
      dsatsPct: 0,
    });
    const trend = withLinearTrend(
      [
        { label: 'd1', total: 10 },
        { label: 'd2', total: 20 },
        { label: 'd3', total: 30 },
      ],
      'total'
    );
    expect(trend.map((point) => point.__trend)).toEqual([10, 20, 30]);
    expect(withLinearTrend([{ label: 'only', total: 7 }], 'total')[0].__trend).toBe(7);
  });

  it('summarises every chart type for its role="img" label (F15)', () => {
    const t = (key: string, params: Record<string, string | number> = {}) => {
      const template = key
        .split('.')
        .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], en) as string;
      return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name]));
    };
    const base = { points: [], series: [], slices: [] };
    expect(
      summarizeChart(
        {
          ...base,
          type: 'bar',
          title: 'CSAT % - Channel',
          points: [
            { label: 'Web', csatPct: 92.46 },
            { label: 'Email', csatPct: 71 },
          ],
          series: [{ key: 'csatPct', name: 'CSAT %' }],
          goalValue: 80,
          percentScale: true,
        },
        t
      )
    ).toBe(
      'CSAT % - Channel: bar chart with 2 data points. CSAT %: highest 92.5% at Web, lowest 71% at Email. Goal line at 80%.'
    );
    expect(
      summarizeChart(
        {
          ...base,
          type: 'pie',
          title: 'Dissatisfaction Reason',
          slices: [
            { name: 'Slow response', value: 3 },
            { name: 'Other', value: 1 },
          ],
        },
        t
      )
    ).toBe('Dissatisfaction Reason: donut chart. Slow response 3 (75%), Other 1 (25%).');
    expect(
      summarizeChart({ ...base, type: 'gauge', title: 'CSAT Percentage', gaugeValue: 92.54 }, t)
    ).toBe('CSAT Percentage: gauge at 92.5%.');
    expect(
      summarizeChart(
        {
          ...base,
          type: 'line',
          title: 'Conversations - Daily',
          points: [{ label: '2026-12-15', total: 120 }],
          series: [{ key: 'total', name: 'All Conversations' }],
        },
        t
      )
    ).toContain('line chart with 1 data points. All Conversations: highest 120 at 2026-12-15');
  });
});

describe('R8 F8 / B3 / F3 / F11 — input helpers', () => {
  it('accepts only real calendar dates and from <= to (F8)', () => {
    expect(isValidIsoDate('2026-12-16')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026-1-1')).toBe(false);
    expect(isValidIsoDate('16/12/2026')).toBe(false);
    expect(dateError('')).toBeNull();
    expect(dateError(' 2026-12-16 ')).toBeNull();
    expect(dateError('tomorrow')).toBe('invalidDate');
    expect(dateRangeError('', '')).toBeNull();
    expect(dateRangeError('2026-12-01', '')).toBeNull();
    expect(dateRangeError('2026-12-01', '2026-12-01')).toBeNull();
    expect(dateRangeError('2026-12-10', '2026-12-01')).toBe('order');
    expect(dateRangeError('2026-02-30', '2026-12-01')).toBe('invalidDate');
    expect(dateRangeError('2026-12-01', 'x')).toBe('invalidDate');
    expect(dateErrorKey('order')).toBe('reports.filters.errorDateOrder');
    expect(dateErrorKey('invalidDate')).toBe('reports.filters.errorInvalidDate');
  });

  it('keeps a free-text filter value that contains a comma in one piece (B3)', () => {
    const encoded = encodeFilterList(['Slow, rude reply', 'Other']);
    expect(decodeFilterList(encoded)).toEqual(['Slow, rude reply', 'Other']);
    expect(listParam(encoded)).toEqual(['Slow, rude reply', 'Other']);
    expect(encodeFilterList([])).toBe('');
    expect(listParam('')).toBeUndefined();
    expect(listParam(undefined)).toBeUndefined();
    // A plain (non-JSON) value is one value, never split on its comma.
    expect(decodeFilterList('price, too high')).toEqual(['price, too high']);
    expect(decodeFilterList('{"not":"a list"}')).toEqual(['{"not":"a list"}']);
  });

  it('knows which tabs hide the Agent filter (F3) and never invents a duration (F11)', () => {
    expect(isAgentFilterHidden('transfers')).toBe(true);
    expect(isAgentFilterHidden('abandoned')).toBe(true);
    expect(isAgentFilterHidden('routed')).toBe(false);
    expect(durationScalar(undefined)).toBeNull();
    expect(durationScalar(null)).toBeNull();
    expect(durationScalar(Number.NaN)).toBeNull();
    expect(durationScalar(0)).toBe('00:00');
    expect(durationScalar(75)).toBe('01:15');
  });
});

describe('R8 F6 — Live "difference" note carries the full reference text', () => {
  it('has the complete sentence with both bullets in en and ar', () => {
    const normalise = (text: string) => text.replace(/\s+/g, ' ').trim();
    expect(normalise(en.reports.structure.notes.liveDifference)).toBe(
      'Any difference between Routed Conversations and Handled Conversations will be: ' +
        '• Abandoned Conversations ' +
        '• Conversations responded by an agent and resolved by another one (multiple agents)'
    );
    const arabic = ar.reports.structure.notes.liveDifference;
    expect(arabic).not.toContain('…');
    expect(arabic.match(/•/g)).toHaveLength(2);
    expect(arabic).toContain('المحادثات المهجورة');
  });
});

// ---------------------------------------------------------------------
// F17 — reference structure parity
// ---------------------------------------------------------------------

interface DocCard {
  title: string | null;
  type: string;
  r: number;
  c: number;
  w: number;
  h: number;
  columns: string[] | null;
  dims: string | null;
  metrics: string[] | null;
}

interface DocDashboard {
  tabs: string[];
  /** Cards per tab title; single-page dashboards use the key "main". */
  cardsByTab: Map<string, DocCard[]>;
}

const CARD_LINE = /^- (?:(.+?) )?\[([a-z]+)(?:,[^\]]*)?\] r(\d+)c(\d+) (\d+)x(\d+)(.*)$/;

function parseStructureDoc(markdown: string): DocDashboard {
  const tabs: string[] = [];
  const cardsByTab = new Map<string, DocCard[]>();
  let current = 'main';
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('Tabs:')) {
      const value = line.slice('Tabs:'.length).trim();
      if (!value.startsWith('none')) tabs.push(...value.split(' | ').map((tab) => tab.trim()));
      continue;
    }
    if (line.startsWith('## ')) {
      current = line.slice(3).trim();
      continue;
    }
    const match = CARD_LINE.exec(line);
    if (!match) continue;
    const rest = match[7];
    const cols = /cols=(.+)$/.exec(rest);
    const dims = /dims=(.+?)(?: metrics=|$)/.exec(rest);
    const metrics = /metrics=(.+)$/.exec(rest);
    const card: DocCard = {
      title: match[1] ?? null,
      type: match[2],
      r: Number(match[3]),
      c: Number(match[4]),
      w: Number(match[5]),
      h: Number(match[6]),
      columns: cols ? cols[1].split('|').map((column) => column.trim()) : null,
      dims: dims ? dims[1].trim() : null,
      metrics: metrics ? metrics[1].split(', ').map((metric) => metric.trim()) : null,
    };
    if (!cardsByTab.has(current)) cardsByTab.set(current, []);
    cardsByTab.get(current)?.push(card);
  }
  return { tabs, cardsByTab };
}

const DOC_FILES: Array<[string, ReportDashboardKey]> = [
  ['01-live-performance.md', 'live'],
  ['02-historical.md', 'historical'],
  ['03-csat.md', 'csat'],
  ['04-adherence.md', 'adherence'],
  ['05-text-search.md', 'textSearch'],
  ['06-sales-insights.md', 'sales'],
  ['07-labels.md', 'labels'],
];

const titles: Record<string, string> = en.reports.structure.titles;
const columnLabels: Record<string, string> = en.reports.structure.columns;
const noteTexts: Record<string, string> = en.reports.structure.notes;
const tabLabels = new Set<string>(Object.values(en.reports.tabs));

/** Titles differ only by case ("Of"/"of") and the currency placeholder. */
function normaliseTitle(title: string): string {
  return title.replace('<currency>', '{currency}').toLowerCase();
}

describe('R8 F17 — the structure-doc parser', () => {
  it('reads tabs, card type, grid position, size, columns, dims and metrics', () => {
    const parsed = parseStructureDoc(
      [
        '# Sample Dashboard',
        'Filters: Date',
        'Tabs: First Tab | Second Tab',
        '',
        '## First Tab',
        '- [text] r0c0 24x2: "A note."',
        '- Total Things [scalar] r2c0 24x3',
        '- Things - Platforms [bar, stacked/grouped] r5c0 12x9 dims=label, platform metrics=count, sum',
        '- Donut categories: A, B',
        '## Second Tab',
        '- Things Details [table] r0c0 24x10 cols=Session Id|Date|Link',
      ].join('\n')
    );
    expect(parsed.tabs).toEqual(['First Tab', 'Second Tab']);
    expect(parsed.cardsByTab.get('First Tab')).toEqual([
      { title: null, type: 'text', r: 0, c: 0, w: 24, h: 2, columns: null, dims: null, metrics: null },
      { title: 'Total Things', type: 'scalar', r: 2, c: 0, w: 24, h: 3, columns: null, dims: null, metrics: null },
      {
        title: 'Things - Platforms', type: 'bar', r: 5, c: 0, w: 12, h: 9, columns: null,
        dims: 'label, platform', metrics: ['count', 'sum'],
      },
    ]);
    expect(parsed.cardsByTab.get('Second Tab')?.[0].columns).toEqual(['Session Id', 'Date', 'Link']);
    expect(parseStructureDoc('Tabs: none (single page)\n- T [table] r0c0 24x10').tabs).toEqual([]);
  });
});

// docs/ is an INPUT folder of the private repository. The public CI
// mirror is exported without it, so there this suite is reported as
// skipped; everywhere the docs exist it runs and must pass.
describe.skipIf(!existsSync(structureDocsDir))(
  'R8 F17 — REPORT_STRUCTURE matches docs/reference-screens/reports-structure/*.md',
  () => {
    it('covers every reference structure file', () => {
      const files = readdirSync(structureDocsDir)
        .filter((file) => /^\d{2}-.+\.md$/.test(file))
        .sort();
      expect(files).toEqual(DOC_FILES.map(([file]) => file));
      expect(Object.keys(REPORT_STRUCTURE).sort()).toEqual(
        DOC_FILES.map(([, key]) => key).sort()
      );
    });

    it.each(DOC_FILES)('%s -> %s: tabs, order, type, grid and columns', (file, dashboard) => {
      const doc = parseStructureDoc(readFileSync(join(structureDocsDir, file), 'utf8'));
      const structure = REPORT_STRUCTURE[dashboard];
      const tabKeys = Object.keys(structure);

      // Same number of tabs, in the same order; every tab name is a UI tab label.
      const docTabs = doc.tabs.length > 0 ? doc.tabs : ['main'];
      expect(tabKeys).toHaveLength(docTabs.length);
      expect([...doc.cardsByTab.keys()]).toEqual(docTabs);
      for (const tab of doc.tabs) expect(tabLabels.has(tab)).toBe(true);

      docTabs.forEach((docTab, tabIndex) => {
        const docCards = doc.cardsByTab.get(docTab) ?? [];
        const cards = structure[tabKeys[tabIndex]];
        const where = `${file} / ${docTab}`;
        // Same cards in the same order.
        expect(cards.length, where).toBe(docCards.length);
        docCards.forEach((docCard, index) => {
          const card = cards[index];
          const at = `${where} / card ${index + 1} (${docCard.title ?? 'text'})`;
          expect(card.type, at).toBe(docCard.type);
          expect({ r: card.r, c: card.c, w: card.w, h: card.h }, at).toEqual({
            r: docCard.r,
            c: docCard.c,
            w: docCard.w,
            h: docCard.h,
          });
          if (docCard.type === 'text') {
            expect(card.noteKey, at).toBeTruthy();
            expect(noteTexts[card.noteKey as string], at).toBeTruthy();
          } else {
            expect(card.titleKey, at).toBeTruthy();
            expect(normaliseTitle(titles[card.titleKey as string] ?? ''), at).toBe(
              normaliseTitle(docCard.title ?? '')
            );
          }
          if (docCard.type === 'table') {
            expect(card.columns?.length, at).toBeGreaterThan(0);
          }
          if (docCard.columns) {
            expect(
              (card.columns ?? []).map((column) => columnLabels[column]),
              at
            ).toEqual(docCard.columns);
          }
          if (docCard.dims) expect(card.dims, at).toBe(docCard.dims);
          if (docCard.metrics) expect(card.metrics, at).toEqual(docCard.metrics);
        });
      });
    });
  }
);
