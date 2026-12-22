/**
 * "Skip for now" flag of the Home onboarding banner (work order R8 F16).
 * It is stored per user AND per workspace: skipping it in one workspace,
 * or as one user on a shared browser, never hides it for another.
 */
export function onboardingSkipStorageKey(
  userId: number | null | undefined,
  workspaceId: number | null | undefined
): string {
  return `omni-onboarding-skipped:u${userId ?? 'anon'}:w${workspaceId ?? 'none'}`;
}

export function readOnboardingSkipped(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
