const KEY = 'fonex_omni_invitation';

/** The token of an invitation link waits here while the person signs in at Keycloak, in this tab only. */
export const invitationToken = {
  read: (): string => window.sessionStorage.getItem(KEY) ?? '',
  keep: (token: string): void => window.sessionStorage.setItem(KEY, token),
  forget: (): void => window.sessionStorage.removeItem(KEY),
};
