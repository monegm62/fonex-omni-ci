import { raisedOn, readableInk, readableOn, softOn } from '@widget/colour';

export { readableOn };

export interface WorkspaceBranding {
  product_name?: string;
  primary_color?: string;
  primary_dark_color?: string;
  accent_color?: string;
  logo_url?: string | null;
  workspace_logo_url?: string | null;
  workspace_website?: string | null;
}

export const DEFAULT_BRANDING: Required<
  Pick<WorkspaceBranding, 'product_name' | 'primary_color' | 'primary_dark_color' | 'accent_color'>
> = {
  product_name: 'Fonex Omni',
  primary_color: '#1B2559',
  primary_dark_color: '#131B45',
  accent_color: '#FFC531',
};

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

export function isValidHexColor(value: string | undefined | null): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value);
}

export function applyBrandTokens(branding?: WorkspaceBranding | null): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const primary = isValidHexColor(branding?.primary_color)
    ? branding.primary_color
    : DEFAULT_BRANDING.primary_color;
  const primaryDark = isValidHexColor(branding?.primary_dark_color)
    ? branding.primary_dark_color
    : DEFAULT_BRANDING.primary_dark_color;
  const accent = isValidHexColor(branding?.accent_color)
    ? branding.accent_color
    : DEFAULT_BRANDING.accent_color;

  root.style.setProperty('--omni-brand', primary);
  root.style.setProperty('--omni-on-brand', readableOn(primary));
  root.style.setProperty('--omni-on-brand-soft', softOn(primary));
  root.style.setProperty('--omni-brand-raised', raisedOn(primary));
  root.style.setProperty('--omni-brand-dark', primaryDark);
  root.style.setProperty('--omni-on-brand-dark', readableOn(primaryDark));
  root.style.setProperty('--omni-primary', readableInk(primary));
  root.style.setProperty('--omni-primary-dark', readableInk(primaryDark));
  root.style.setProperty('--omni-accent', accent);
  root.style.setProperty('--omni-on-accent', readableOn(accent));

  if (branding?.product_name) {
    document.title = branding.product_name;
  }
}
