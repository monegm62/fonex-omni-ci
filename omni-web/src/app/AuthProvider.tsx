import { createContext, useEffect, type ReactNode } from 'react';
import { useAuthStore } from '@/stores/auth.store';
import { getOidcManager } from '@/app/oidc';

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
    const handleSilentRenewError = () => {
      useAuthStore.setState({ error: 'Silent token renewal failed' });
    };

    manager.events?.addUserLoaded?.(handleUserLoaded);
    manager.events?.addSilentRenewError?.(handleSilentRenewError);

    return () => {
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
