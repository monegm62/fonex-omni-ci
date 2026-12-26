// The company chooses its colour freely. These say which text can be read on it, and how dark it has to be to be
// read as text itself. Used by the app and by the chat widget; the help page has the same rule in Ruby
// (Omni::ReadableColour).

const WHITE = '#FFFFFF';
const NAVY = '#131B45';
const BLACK = '#000000';
/** WCAG AA for small text. */
const READABLE = 4.5;

const channels = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb: number[]): string =>
  `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`.toUpperCase();

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(one: string, other: string): number {
  const [a, b] = [luminance(one), luminance(other)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** `share` of the colour, the rest white: the tints behind chosen rows. */
export function mixWithWhite(hex: string, share: number): string {
  return toHex(channels(hex).map((c) => c * share + 255 * (1 - share)));
}

/** White or dark text, whichever can be read on the colour. Black only where neither white nor navy can. */
export function readableOn(background: string): string {
  return [WHITE, NAVY].find((text) => contrast(text, background) >= READABLE) ?? BLACK;
}

/** The same colour, darker only as far as needed to be read as text on white and on its own light tint. */
export function readableInk(hex: string): string {
  const paper = mixWithWhite(hex, 0.12);
  for (let share = 1; share > 0; share -= 0.02) {
    const ink = share === 1 ? hex : toHex(channels(hex).map((c) => c * share));
    if (contrast(ink, paper) >= READABLE) return ink;
  }
  return BLACK;
}

/** `share` of one colour laid over another. */
function blend(top: string, share: number, under: string): string {
  const base = channels(under);
  return toHex(channels(top).map((c, i) => c * share + base[i] * (1 - share)));
}

/** The text of a surface, a little see-through where it can still be read, for what is less important. */
export function softOn(surface: string, share = 0.8): string {
  const text = readableOn(surface);
  const soft = blend(text, share, surface);
  return contrast(soft, surface) >= READABLE ? soft : text;
}

/** A raised part of a surface (the open page, a small button): towards its text, or away when the text would suffer. */
export function raisedOn(surface: string, share = 0.12): string {
  const text = readableOn(surface);
  const raised = blend(text, share, surface);
  return contrast(text, raised) >= READABLE ? raised : blend(text === WHITE ? BLACK : WHITE, share, surface);
}
