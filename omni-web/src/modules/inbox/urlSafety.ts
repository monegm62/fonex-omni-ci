/**
 * Validates attachment URLs for safe <a href> rendering (Phase 3 Review 🟡 11).
 * Allows only:
 *  - https: URLs
 *  - same-origin blob: URLs (e.g. blob:https://our-host/...)
 *  - safe same-origin relative paths (/rails/active_storage/... or /api/omni/v1/...)
 */
export function safeAttachmentHref(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (
    (trimmed.startsWith('/rails/active_storage/') || trimmed.startsWith('/api/omni/v1/')) &&
    !trimmed.startsWith('//')
  ) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
    if (parsed.protocol === 'blob:' && typeof window !== 'undefined' && window.location?.origin) {
      if (trimmed.startsWith(`blob:${window.location.origin}/`)) {
        return trimmed;
      }
    }
    return null;
  } catch {
    return null;
  }
}
