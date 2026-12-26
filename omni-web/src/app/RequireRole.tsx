import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { hasRole, landingPath, type OmniRole } from '@/app/navigation';
import { OmniLoader } from '@/design-system/OmniLoader';
import { useAuthStore } from '@/stores/auth.store';

export interface RequireRoleProps {
  min?: OmniRole;
  children: ReactNode;
}

/** Index route: waits behind RequireRole, so the role is the signed-in one. */
export function LandingRedirect() {
  return <Navigate to={landingPath(useAuthStore((s) => s.role))} replace />;
}

export function RequireRole({ min, children }: RequireRoleProps) {
  const initialized = useAuthStore((s) => s.initialized);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const role = useAuthStore((s) => s.role);
  const { pathname, search } = useLocation();

  if (!initialized) {
    return <OmniLoader />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/auth/login" replace state={{ returnTo: pathname + search }} />;
  }

  if (min && role === null) {
    return <Navigate to={landingPath(role)} replace />;
  }

  if (min && !hasRole(role, min)) {
    return <Navigate to="/access-denied" replace />;
  }

  return <>{children}</>;
}
