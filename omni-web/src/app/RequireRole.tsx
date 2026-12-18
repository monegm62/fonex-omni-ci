import type { ReactNode } from 'react';
import { Navigate } from 'react-router';
import { hasRole, type OmniRole } from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';

export interface RequireRoleProps {
  min?: OmniRole;
  children: ReactNode;
}

export function RequireRole({ min, children }: RequireRoleProps) {
  const initialized = useAuthStore((s) => s.initialized);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const role = useAuthStore((s) => s.role);

  if (!initialized) {
    return null;
  }

  if (!isAuthenticated) {
    return <Navigate to="/auth/login" replace />;
  }

  if (min && !hasRole(role, min)) {
    return <Navigate to="/access-denied" replace />;
  }

  return <>{children}</>;
}
