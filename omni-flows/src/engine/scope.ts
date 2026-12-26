/** What `{{...}}` can reach in one activation: the run's context plus live flow data. */
import type { Store } from './store.js';
import type { FlowVersion, Run } from './types.js';

export const MAX_TABLE_ROWS = 1_000;

export type Scope = Run['context'] & {
  config: Record<string, unknown>;
  translate: Record<string, string>;
};

/** The exact language, its base (`ar-EG` → `ar`), English, then whatever there is. */
export function pickTranslations(translations: FlowVersion['translations'], language: string) {
  const byName = new Map(Object.entries(translations).map(([name, texts]) => [name.toLowerCase(), texts]));
  const wanted = language.toLowerCase();
  const found = byName.get(wanted) ?? byName.get(wanted.split(/[-_]/)[0]) ?? byName.get('en');
  return found ?? byName.values().next().value ?? {};
}

// The words and the rule are omni-ai's `runtime/language.py`: keep the two alike.
const words = (list: string) => new Set(list.split(' '));
const FRANCO_WORDS = words(
  'el ana enta enty ezay ezzay fein fen feen bkam bekam kam msh mesh mish keda kda aho eh leh momken ' +
    'mawgood mawgoud shasha rakamy rakami law lw bas tamam aywa ayez ayza awez awza mafeesh mafish fe fi ' +
    'ya ely elly dah deh di da enaharda bokra emta 3ayez 3ayza 3awez 3andak 3andoko el8y',
);
const ENGLISH_WORDS = words(
  'the is are am you your my i it of to and for have has what where when how why can do does did please ' +
    'thanks thank hello hi hey yes not this that with want need order price stock help we would could ' +
    'should from there here any some much many good morning',
);
const OTHER_WORDS = words(
  'je tu vous nous est sont le la les un une des du de et pas pour bonjour merci avec quel quelle mon ma ' +
    'commande suis hola gracias los las por para que como donde cuando quiero pedido mi ich sie ist und der ' +
    'die das nicht mit wie wo hallo danke bitte mein meine ciao grazie il sono dove quanto che non per ' +
    'questo vorrei',
);
/** A digit standing for an Arabic sound inside a word: 3ayez, t2oly, embare7. */
const FRANCO_DIGIT = /^(?:[2-9][a-z]+|[a-z]+[2-9][a-z]+|[a-z]{3,}[2-9])$/;

/** "2kg", "3pm", "2nd" and "5eme" have the shape of a Franco word and are not one. */
const MEASURE = /^\d+(?:kg|g|mg|km|cm|mm|m|gb|tb|mb|ml|l|hz|ghz|w|v|pm|am|st|nd|rd|th|e|er|eme|k|x|d|h|min|inch|in|mp|mah)$/;

const francoByDigit = (word: string) => {
  if (MEASURE.test(word)) return false;
  const digits = word.match(/[235789]/g)?.length ?? 0;
  return digits >= 1 && digits <= 2 && FRANCO_DIGIT.test(word);
};

/**
 * Arabic (in its own script or as Franco-Arabic) or English, when the text shows it. Another
 * language in Latin letters is neither: the conversation's language then stands.
 */
export function detectLanguage(text: string): 'ar' | 'en' | undefined {
  if (/\p{Script=Arabic}/u.test(text)) return 'ar';
  const said = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const count = (list: Set<string>) => said.filter((word) => list.has(word)).length;
  const english = count(ENGLISH_WORDS);
  const other = count(OTHER_WORDS);
  const franco = count(FRANCO_WORDS);
  const digits = said.filter(francoByDigit).length;
  // "Is the iphone5 in stock?" has such a word too.
  if (digits > 0 && digits + franco >= english && digits + franco > other) return 'ar';
  if (franco >= 2 && franco > other) return 'ar';
  return english > other ? 'en' : undefined;
}

/** Steps that follow each other at once share what they read. */
const TABLES_MS = 1_000;

export interface TablesRead {
  at: number;
  tables: Record<string, unknown[]>;
}

/**
 * Loaded per activation and never stored in the run: a table row switched off must stop showing
 * at once (B1-B3).
 */
export async function loadScope(
  store: Store, run: Run, version: FlowVersion, now: Date, log: ((line: string) => void) | undefined,
  activation: { read?: TablesRead },
): Promise<Scope> {
  const age = now.getTime() - (activation.read?.at ?? -Infinity);
  if (!(age >= 0 && age < TABLES_MS)) {
    activation.read = { at: now.getTime(), tables: await readTables(store, run, version, now, log) };
  }
  return {
    ...run.context,
    config: { ...version.configurations, ...activation.read!.tables },
    translate: pickTranslations(version.translations, run.context.context.language),
  };
}

async function readTables(
  store: Store, run: Run, version: FlowVersion, now: Date, log?: (line: string) => void,
): Promise<Record<string, unknown[]>> {
  const tableKeys = version.configurationSchema.filter((e) => e.type === 'table').map((e) => e.key);
  if (tableKeys.length === 0) return {};
  const tables = await store.tableRows(run.accountId, version.flowId, tableKeys, now);
  for (const [key, rows] of Object.entries(tables)) {
    if (rows.length <= MAX_TABLE_ROWS) continue;
    tables[key] = rows.slice(0, MAX_TABLE_ROWS);
    log?.(`flow ${version.flowId}: table ${key} has more than ${MAX_TABLE_ROWS} rows; the rest are left out`);
  }
  return tables;
}
