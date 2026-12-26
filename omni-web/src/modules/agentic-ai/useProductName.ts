import { DEFAULT_BRANDING } from '@/design-system/branding';
import { useAuthStore } from '@/stores/auth.store';

/** The product's name (white-label): the built-in MCP server is shown under it. */
export function useProductName(): string {
  return useAuthStore((s) => s.branding.product_name) || DEFAULT_BRANDING.product_name;
}
