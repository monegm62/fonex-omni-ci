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

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** White or dark text, whichever is easier to read on a colour a workspace chose. */
export function readableOn(background: string): string {
  const light = luminance(background);
  const dark = luminance(DEFAULT_BRANDING.primary_dark_color);
  return 1.05 / (light + 0.05) >= (light + 0.05) / (dark + 0.05) ? '#FFFFFF' : DEFAULT_BRANDING.primary_dark_color;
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

  root.style.setProperty('--omni-primary', primary);
  root.style.setProperty('--omni-primary-dark', primaryDark);
  root.style.setProperty('--omni-accent', accent);
  root.style.setProperty('--omni-on-accent', readableOn(accent));

  if (branding?.product_name) {
    document.title = branding.product_name;
  }
}
