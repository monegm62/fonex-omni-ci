import { OmniWidgetClient } from './client';
import { FonexOmniShadowWidget } from './shadow-widget';
import type { OmniWidgetConfig, WidgetInitOptions } from './types';

export * from './types';
export * from './i18n';
export { OmniWidgetClient, FonexOmniShadowWidget };

export const WIDGET_VERSION = '0.2.0';
// The built script tag bundle replaces window.FonexOmniWidget with these exports.
export { WIDGET_VERSION as version, initWidget as init };

export function normalizeWidgetConfig(input: OmniWidgetConfig): Required<OmniWidgetConfig> {
  if (!input.channelTag.trim()) {
    throw new Error('channelTag is required');
  }
  if (!input.baseUrl.trim()) {
    throw new Error('baseUrl is required');
  }
  return {
    channelTag: input.channelTag.trim(),
    baseUrl: input.baseUrl.replace(/\/+$/, ''),
    primaryColor: input.primaryColor ?? '#1B2559',
    position: input.position ?? 'bottom-right',
    locale: input.locale ?? 'en',
  };
}

let activeInstance: FonexOmniShadowWidget | null = null;

export async function initWidget(options: WidgetInitOptions): Promise<FonexOmniShadowWidget> {
  if (!options.websiteToken.trim()) {
    throw new Error('websiteToken is required');
  }
  if (!options.baseUrl.trim()) {
    throw new Error('baseUrl is required');
  }
  if (activeInstance && !options.inlineContainer) {
    activeInstance.destroy();
  }
  const instance = new FonexOmniShadowWidget(options);
  // Known before it has loaded: a second start in the meantime replaces it.
  if (!options.inlineContainer) {
    activeInstance = instance;
  }
  await instance.mount();
  return instance;
}

export function autoInitFromScriptTag(doc: Document = document): Promise<FonexOmniShadowWidget | null> {
  const script =
    (doc.currentScript as HTMLScriptElement | null) ??
    (doc.querySelector('script[data-website-token]') as HTMLScriptElement | null);
  if (!script) return Promise.resolve(null);

  const websiteToken = script.getAttribute('data-website-token') ?? '';
  const baseUrl = script.getAttribute('data-base-url') ?? window.location.origin;
  if (!websiteToken) return Promise.resolve(null);

  return initWidget({
    websiteToken,
    baseUrl,
    locale: script.getAttribute('data-locale') ?? undefined,
    identifier: script.getAttribute('data-identifier') ?? undefined,
    identifierHash: script.getAttribute('data-identifier-hash') ?? undefined,
  });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const win = window as unknown as Record<string, unknown>;
  win['FonexOmniWidget'] = {
    version: WIDGET_VERSION,
    init: initWidget,
    autoInitFromScriptTag,
    normalizeWidgetConfig,
  };
  if (document.currentScript?.getAttribute('data-website-token')) {
    void autoInitFromScriptTag(document);
  }
}
