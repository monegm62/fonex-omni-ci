import { createContext, useEffect, type ReactNode } from 'react';
import { useAuthStore } from '@/stores/auth.store';
import { getOidcManager } from '@/app/oidc';
import { growingDelay, renewSignIn } from '@/app/renewSignIn';

export interface AuthContextValue {
  initialized: boolean;
  isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextValue>({
  initialized: false,
  isAuthenticated: false,
});

export interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const initialized = useAuthStore((s) => s.initialized);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  useEffect(() => {
    void useAuthStore.getState().initialize();

    const manager = getOidcManager();
    const handleUserLoaded = (oidcUser: { access_token?: string } | null) => {
      if (oidcUser?.access_token) {
        useAuthStore.setState({ accessToken: oidcUser.access_token });
      }
    };
    let retry: ReturnType<typeof setTimeout> | undefined;
    const renewLater = (failures: number) => {
      clearTimeout(retry);
      retry = setTimeout(() => {
        void renewSignIn().then((renewed) => {
          if (!renewed && useAuthStore.getState().accessToken) renewLater(failures + 1);
        });
      }, growingDelay(failures));
    };
    const handleSilentRenewError = (err?: Error) => {
      useAuthStore.setState({ error: 'Silent token renewal failed' });
      // After sleep the network comes back later than the page. An answer of Keycloak is final.
      if (err?.name !== 'ErrorResponse') renewLater(0);
    };

    manager.events?.addUserLoaded?.(handleUserLoaded);
    manager.events?.addSilentRenewError?.(handleSilentRenewError);

    return () => {
      clearTimeout(retry);
      manager.events?.removeUserLoaded?.(handleUserLoaded);
      manager.events?.removeSilentRenewError?.(handleSilentRenewError);
    };
  }, []);

  return (
    <AuthContext.Provider value={{ initialized, isAuthenticated }}>
      {children}
    </AuthContext.Provider>
  );
}
