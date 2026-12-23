export interface FeatureFlagEnv {
  DEV?: boolean;
  VITE_ENABLE_PHASE_PLACEHOLDERS?: string;
}

/**
 * Future-phase placeholder pages ("Scheduled — Phase N") are enabled only in Vite dev mode
 * or when VITE_ENABLE_PHASE_PLACEHOLDERS=true is explicitly passed (e.g., staging/E2E builds).
 * Standard production release builds keep placeholder routes disabled.
 */
export function arePhasePlaceholdersEnabled(
  env: FeatureFlagEnv = import.meta.env as FeatureFlagEnv
): boolean {
  if (env.VITE_ENABLE_PHASE_PLACEHOLDERS === 'false') return false;
  if (env.VITE_ENABLE_PHASE_PLACEHOLDERS === 'true') return true;
  return Boolean(env.DEV);
}
