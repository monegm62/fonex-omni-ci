import { beforeEach, describe, expect, it } from 'vitest';
import { contrast } from '../src/colour';
import { initWidget, type PublicWidgetConfig } from '../src/index';
import { CONFIG } from './support';

async function draw(change: Partial<PublicWidgetConfig>, locale = 'en'): Promise<ShadowRoot> {
  const widget = await initWidget({
    websiteToken: 'wt-live',
    baseUrl: 'https://chat.demo.local',
    staticConfig: { ...CONFIG, ...change },
    initialOpen: true,
    previewMode: true,
    locale,
  });
  return widget.getShadowRoot()!;
}

const rule = (root: ShadowRoot, name: string) => {
  const css = root.querySelector('style')!.textContent!;
  return css.slice(css.indexOf(`${name} {`)).split('}')[0];
};

describe('the look of the widget', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
  });

  it.each(['#FFD54A', '#FFFFFF', '#FF8A00', '#1B2559'])('writes readable text on the company colour %s', async (colour) => {
    const root = await draw({ appearance: { ...CONFIG.appearance, primary_color: colour, bubble_color: colour } });
    for (const name of ['.header', '.msg-in', '.send-btn', '.primary-btn', '.launcher']) {
      const text = /[^-]color: (#\w{6})/.exec(rule(root, name))![1];
      expect(rule(root, name)).toContain(`background: ${colour}`);
      expect(contrast(text, colour)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(/[^-]color: (#\w{6})/.exec(rule(root, '.tool-btn:hover'))![1], '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
  });

  // In a column, "start" is the left side in English and the right side in Arabic.
  it.each([
    ['left', 'en', 'flex-start'],
    ['right', 'en', 'flex-end'],
    ['left', 'ar', 'flex-end'],
    ['right', 'ar', 'flex-start'],
  ] as const)('keeps the button on the %s side in %s when the panel opens', async (side, locale, align) => {
    const root = await draw({ position: { ...CONFIG.position, side } }, locale);
    expect(rule(root, '.wrap')).toContain(`align-items: ${align};`);
    expect(rule(root, '.launcher')).not.toContain('margin-inline-start');
  });

  it('ties the names of the first form to its fields, and names the language button', async () => {
    const root = await draw({
      advanced: { ...CONFIG.advanced, enable_pre_chat_form: true, pre_chat_fields: ['name', 'email', 'phone'] },
      languages: { ...CONFIG.languages, supported_locales: ['en', 'ar'] },
    });
    const inputs = Array.from(root.querySelectorAll('form input'));
    expect(inputs).toHaveLength(3);
    for (const input of inputs) expect(root.querySelector(`label[for="${input.id}"]`)?.textContent).toBeTruthy();
    expect(root.querySelector('[data-action="cycle-lang"]')?.getAttribute('aria-label')).toBe('Choose your language (EN)');
  });
});
