import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyBrandTokens } from '@/design-system/branding';
import { contrast, mixWithWhite, raisedOn, readableOn, softOn } from '@widget/colour';

const css = readFileSync('src/design-system/tokens.css', 'utf8');
const token = (name: string) => new RegExp(`--${name}: (#[0-9A-F]{6});`, 'i').exec(css)![1];
/** The strongest tint the product puts behind small grey text: the chosen conversation, a table's head. */
const tint = mixWithWhite(token('omni-primary'), 0.12);

describe('grey text', () => {
  it('can be read on white, on the page and on a chosen row', () => {
    for (const grey of ['omni-text-secondary', 'omni-text-muted']) {
      expect(contrast(token(grey), '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token(grey), token('omni-bg-page'))).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(token('omni-text-secondary'), tint)).toBeGreaterThanOrEqual(4.5);
  });

  it('is the colour of the example text in every field', () => {
    expect(css).toMatch(/::placeholder\s*{\s*color: var\(--omni-text-muted\)/);
  });
});

describe("a company's own colour", () => {
  const applied = (name: string) => document.documentElement.style.getPropertyValue(`--${name}`);

  it.each(['#FFD54A', '#FFFFFF', '#7FDBFF', '#FF8A00', '#808080', '#1B2559', '#000000'])('%s can be read on and read as text', (colour) => {
    applyBrandTokens({ primary_color: colour, primary_dark_color: colour, accent_color: colour });
    expect(applied('omni-brand')).toBe(colour);
    expect(contrast(applied('omni-on-brand'), colour)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(applied('omni-on-brand-dark'), colour)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(applied('omni-on-accent'), colour)).toBeGreaterThanOrEqual(4.5);
    for (const paper of ['#FFFFFF', mixWithWhite(colour, 0.12)]) {
      expect(contrast(applied('omni-primary'), paper)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(['#2563EB', '#DC2626', '#767676', '#FFD54A', '#1B2559'])('the quiet text and the raised parts on %s can be read too', (colour) => {
    applyBrandTokens({ primary_color: colour });
    expect(contrast(applied('omni-on-brand-soft'), colour)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(applied('omni-on-brand'), applied('omni-brand-raised'))).toBeGreaterThanOrEqual(4.5);
    // The small buttons and the picture in the head of the widget, and its second line.
    for (const share of [0.14, 0.18, 0.26]) expect(contrast(readableOn(colour), raisedOn(colour, share))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(softOn(colour, 0.9), colour)).toBeGreaterThanOrEqual(4.5);
  });

  it('looks as before on our own colour', () => {
    expect([softOn('#1B2559'), raisedOn('#1B2559')]).toEqual([token('omni-on-brand-soft'), token('omni-brand-raised')]);
  });

  it('changes nothing for a colour that is dark enough', () => {
    applyBrandTokens({ primary_color: '#114455' });
    expect(applied('omni-primary')).toBe('#114455');
    expect(applied('omni-on-brand')).toBe('#FFFFFF');
  });

  it('paints every surface with the chosen colour, and "white" on it with the text that fits', () => {
    for (const surface of ['omni-sidebar', 'bg-\\[var\\(--omni-primary\\)\\]', 'bg-\\[var\\(--omni-primary-dark\\)\\]']) {
      const rule = css.slice(css.indexOf(`.${surface} {`)).split('}')[0];
      expect(rule).toMatch(/background(-color)?: var\(--omni-brand/);
      expect(rule).toContain('--color-white: var(--omni-on-brand');
    }
  });
});
