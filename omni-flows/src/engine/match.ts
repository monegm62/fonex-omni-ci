/**
 * How a typed answer finds a button (design 7), and the one regex engine for user patterns.
 * The Arabic rule is close to omni-ai's `kb/text.py`; where they differ, `dev/shared-tests/customer-words.json` says so.
 */
import { createRequire } from 'node:module';

const { RE2 } = createRequire(import.meta.url)('re2-wasm') as typeof import('re2-wasm');

const TASHKEEL = /[\u064B-\u065F\u0670\u0640]/g;
const LETTERS: Record<string, string> = {
  'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ى': 'ي', 'ة': 'ه', 'ؤ': 'و', 'ئ': 'ي',
};
const MAX_COMPARED = 200;
/** Share of a phrase's characters that may differ. */
const TOLERANCE = 0.2;

export const normalize = (text: string): string =>
  text
    .replace(TASHKEEL, '')
    .replace(/[أإآٱىةؤئ]/g, (letter) => LETTERS[letter])
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) & 0xf))
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(^|\s)ال/g, '$1');

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

export function similar(left: string, right: string): boolean {
  const a = normalize(left).slice(0, MAX_COMPARED);
  const b = normalize(right).slice(0, MAX_COMPARED);
  if (!a || !b) return false;
  return a === b || distance(a, b) <= Math.floor(Math.max(a.length, b.length) * TOLERANCE);
}

export const matchPhrase = (text: string, phrases: string[]) => phrases.find((p) => similar(text, p));

/** A button as it was sent, kept in the run until the customer answers. */
export interface OfferedOption {
  payload: string;
  title: string;
  port: string;
  params: Record<string, string>;
}

export function matchOption(
  message: { text: string; payload: string | null },
  options: OfferedOption[],
): OfferedOption | undefined {
  const pressed = message.payload && options.find((o) => o.payload === message.payload);
  if (pressed) return pressed;
  const typed = normalize(message.text);
  if (!typed) return undefined;
  const exact = options.find((o) => normalize(o.title) === typed);
  if (exact) return exact;
  if (/^\d{1,3}$/.test(typed)) return options[Number(typed) - 1];
  return options.find((o) => similar(message.text, o.title));
}

export interface SafeRegex {
  test: (input: string) => boolean;
}

type Compiled = SafeRegex & { wrapper?: { delete?: () => void } };
const MAX_CACHED = 200;
const cache = new Map<string, Compiled | null>();

/**
 * A linear-time expression, or null when RE2 cannot run it (lookaround, backreferences, bad
 * syntax). Compiled objects live in wasm memory, so they are kept and freed by hand.
 */
export function safeRegex(pattern: string): SafeRegex | null {
  const cached = cache.get(pattern);
  if (cached !== undefined) return cached;
  let compiled: Compiled | null;
  try {
    compiled = new RE2(pattern, 'u') as unknown as Compiled;
  } catch {
    compiled = null;
  }
  if (cache.size >= MAX_CACHED) {
    const [oldest, dropped] = cache.entries().next().value!;
    dropped?.wrapper?.delete?.();
    cache.delete(oldest);
  }
  cache.set(pattern, compiled);
  return compiled;
}
