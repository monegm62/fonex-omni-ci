import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { DEFAULT_BRANDING } from '@/design-system/branding';
import { OmniLogo } from '@/design-system/OmniLogo';

/** Same background as the Keycloak sign-in page, so signing in reads as one continuous screen. */
export function AuthScreen({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <div
      data-testid={testId}
      className="min-h-screen w-full flex flex-col items-center justify-center p-6"
      style={{ backgroundColor: DEFAULT_BRANDING.primary_color }}
    >
      <div className="w-full max-w-[440px] flex flex-col items-center gap-5">
        <OmniLogo size="lg" productName="fonex" />
        {children}
      </div>
    </div>
  );
}

export function AuthCard({ children }: { children: ReactNode }) {
  return (
    <div className="w-full rounded-[12px] bg-white px-6 py-8 text-center shadow-[0_20px_50px_rgba(10,15,45,0.28)] sm:px-9 sm:py-9">
      {children}
    </div>
  );
}

/** The wait is short: a spinner to look at, the sentence for screen readers. */
export function AuthWaiting({ label }: { label: string }) {
  return (
    <p role="status">
      <Loader2
        className="h-7 w-7 animate-spin text-white motion-reduce:animate-none"
        aria-hidden="true"
      />
      <span className="sr-only">{label}</span>
    </p>
  );
}
